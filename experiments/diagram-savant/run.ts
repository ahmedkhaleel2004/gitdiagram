// Compare Luna and Savant with the production prompts and validation loop.
import { reserve, savantClient } from "./gateway";
import { zodResponseFormat } from "openai/helpers/zod";
import { loadRepository } from "./repos";
import { createHash } from "node:crypto";

import { appendFile, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ZodType } from "zod";
import {
  diagramGraphSchema,
  MAX_GRAPH_ATTEMPTS,
  type DiagramGraph,
} from "~/features/diagram/graph";
import {
  architectureOutputSchema,
  expandArchitectureGraph,
  readArchitectureProgress,
} from "~/server/generate/architecture-output";
import { applyEdgeEvidence } from "~/server/generate/edge-evidence";
import { toTaggedMessage } from "~/server/generate/format";
import {
  streamCompletion,
  generateStructuredOutput,
} from "~/server/generate/openai";
import {
  ARCHITECTURE_SLOW_RETRY_MS,
  getArchitectureReasoningEffort,
  GRAPH_REASONING_EFFORT,
  GRAPH_TEXT_VERBOSITY,
  EXPLANATION_TEXT_VERBOSITY,
} from "~/server/generate/generation-policy";
import {
  buildFileTreeLookup,
  compileDiagramGraph,
  formatGraphValidationFeedback,
  isRepairableWithoutRetry,
  normalizeKnownGraphPaths,
  stripUnknownGraphPaths,
  validateDiagramGraph,
} from "~/server/generate/graph";
import {
  SYSTEM_ARCHITECTURE_PROMPT,
  SYSTEM_GRAPH_PROMPT,
} from "~/server/generate/prompts";
import type { CallUsage as BaseUsage } from "../diagram-ember/cost";
type CallUsage = BaseUsage & { billed?: number };
import { callCostUsd } from "../diagram-ember/cost";
export const OUT = join(import.meta.dir, "out");
const LUNA = "gpt-6-luna";
const [slug, samplesArg = "1", armsArg = "luna"] = process.argv.slice(2);
if (
  !slug?.includes("/") ||
  !Object.hasOwn(
    await Bun.file(join(import.meta.dir, "expected.json")).json(),
    slug,
  )
)
  throw new Error("usage: run.ts owner/repo [samples] [arm,arm]");
const [username, repo] = slug.split("/") as [string, string];
const samples = Number(samplesArg);
const firstSample = Number(process.env.FIRST_SAMPLE ?? 1);
const arms = armsArg.split(",");
if (
  arms.some(
    (a) =>
      !["luna", "savant", "extended", "full", "brief", "packages"].includes(a),
  )
)
  throw Error("Unknown benchmark variant");

interface ModelCall {
  text: string;
  usage: CallUsage | null;
  firstTextMs: number | null;
  /** First moment the explanation the visitor sees had any text. */
  firstExplanationMs: number | null;
  explanationCompleteMs: number | null;
  totalMs: number;
}

type Effort = "low" | "medium" | "high";

async function callModel(params: {
  arm: string;
  system: string;
  user: string;
  schema: ZodType;
  schemaName: string;
  effort: Effort;
  streaming: boolean;
}): Promise<ModelCall> {
  const started = performance.now();
  let text = "";
  let firstTextMs: number | null = null;
  let firstExplanationMs: number | null = null;
  let explanationCompleteMs: number | null = null;
  const onChunk = (chunk: string) => {
    const now = performance.now() - started;
    firstTextMs ??= now;
    text += chunk;
    if (!params.streaming || explanationCompleteMs !== null) return;
    const progress = readArchitectureProgress(text);
    if (progress.text && firstExplanationMs === null) firstExplanationMs = now;
    if (progress.complete) explanationCompleteMs = now;
  };
  let usage: CallUsage | null = null;

  if (params.arm === "luna") {
    const provider = "openai",
      model = LUNA,
      apiKey = undefined;
    const effort = params.effort;
    if (params.streaming) {
      const stream = await streamCompletion({
        provider,
        model,
        systemPrompt: params.system,
        userPrompt: params.user,
        outputSchema: params.schema,
        apiKey,
        reasoningEffort: effort,
        textVerbosity: EXPLANATION_TEXT_VERBOSITY,
      });
      for await (const chunk of stream.stream) onChunk(chunk);
      const measured = await stream.usagePromise;
      usage = measured && {
        model,
        inputTokens: measured.inputTokens,
        cachedInputTokens: measured.cachedInputTokens ?? 0,
        cacheWriteTokens: measured.cacheWriteTokens ?? 0,
        outputTokens: measured.outputTokens,
        reasoningTokens: measured.reasoningTokens ?? 0,
        serviceTier: measured.serviceTier ?? null,
      };
    } else {
      const result = await generateStructuredOutput({
        provider,
        model,
        systemPrompt: params.system,
        userPrompt: params.user,
        schema: params.schema,
        schemaName: params.schemaName,
        apiKey,
        reasoningEffort: effort,
        textVerbosity: GRAPH_TEXT_VERBOSITY,
      });
      onChunk(result.rawText);
      usage = result.usage && {
        model,
        inputTokens: result.usage.inputTokens,
        cachedInputTokens: result.usage.cachedInputTokens ?? 0,
        cacheWriteTokens: result.usage.cacheWriteTokens ?? 0,
        outputTokens: result.usage.outputTokens,
        reasoningTokens: result.usage.reasoningTokens ?? 0,
        serviceTier: result.usage.serviceTier ?? null,
      };
    }
  } else {
    const model = "subquadratic/subq-savant-1.5";
    const client = savantClient();
    const request = {
      model,
      stream: true as const,
      stream_options: { include_usage: true },
      reasoning: { effort: params.effort },
      provider: {
        max_price: { prompt: 0.05, completion: 0.25 },
        require_parameters: true,
      },

      messages: [
        {
          role: "system" as const,
          content:
            params.arm === "brief"
              ? params.system +
                "\nKeep reasoning to under 500 tokens. Use the provided source index directly. Return compact JSON without indentation."
              : params.system,
        },
        { role: "user" as const, content: params.user },
      ],
      response_format: zodResponseFormat(params.schema, params.schemaName),
      max_tokens: ["savant", "packages"].includes(params.arm) ? 16000 : 32000,
    };
    const settle = reserve(request, params.arm + "/" + slug);
    const stream = await client.chat.completions.create(request);
    let billed: number | undefined;
    let generation = "";

    for await (const chunk of stream) {
      generation = chunk.id ?? generation;
      if ("error" in chunk && chunk.error)
        throw Error(JSON.stringify(chunk.error).slice(0, 350));
      const delta = chunk.choices?.[0]?.delta?.content;
      if (delta) {
        onChunk(delta);
        if (text.length <= delta.length || text.length % 1000 < delta.length)
          await Bun.write(
            join(OUT, params.arm + "-" + slug.replace("/", "__") + ".partial"),
            text,
          );
      }
      if (chunk.usage) {
        const u = chunk.usage;
        if ("cost" in u && typeof u.cost === "number") billed = u.cost;
        usage = {
          model,
          inputTokens: u.prompt_tokens,
          cachedInputTokens: u.prompt_tokens_details?.cached_tokens ?? 0,
          cacheWriteTokens: 0,
          outputTokens: u.completion_tokens,
          reasoningTokens: u.completion_tokens_details?.reasoning_tokens ?? 0,
          serviceTier: chunk.service_tier ?? null,
        };
      }
    }
    if (usage && typeof billed === "number") {
      settle(billed, generation);
      usage.billed = billed;
    }
  }
  return {
    text,
    usage,
    firstTextMs,
    firstExplanationMs,
    explanationCompleteMs,
    totalMs: performance.now() - started,
  };
}

const {
  githubData,
  context,
  sources: small,
} = await Bun.file(join(OUT, slug.replace("/", "__") + ".json")).json();
githubData.pathTypes = new Map(githubData.pathTypes);
const fileTreeLookup = buildFileTreeLookup(githubData.fileTree);

async function runOnce(arm: string, sample: number) {
  const dir = join(OUT, "runs", arm, username + "__" + repo + "__" + sample);
  if (await Bun.file(join(dir, "result.json")).exists()) return;
  if (await Bun.file(join(dir, "prompt.txt")).exists())
    throw Error("Unfinished run. Check provider billing before resuming.");
  const sources = { ...small };
  if (arm === "full" || arm === "packages") {
    const local = await loadRepository(slug);
    if (arm === "packages") {
      for (const path of local.texts.keys())
        if (!path.startsWith("packages/")) {
          local.texts.delete(path);
          local.references.delete(path);
        }
    }
    sources.readPaths = sources.paths = [...local.texts.keys()];
    sources.references = Object.fromEntries(local.references);
    sources.text =
      small.text.split("END SOURCE INDEX")[0] +
      (arm === "packages"
        ? "END SOURCE INDEX\nAll eligible files under packages/ follow.\n"
        : "END SOURCE INDEX\nAll eligible source files follow, including files outside the initial index.\n") +
      Array.from(
        local.texts,
        ([p, t]) => "FILE " + JSON.stringify(p) + "\n" + t + "\nEND FILE",
      ).join("\n\n");
  }
  const userPrompt = toTaggedMessage({
    file_tree: context.fileTree,
    readme: context.readme,
    source_files: sources.text,
  });
  const promptHash = createHash("sha256")
    .update(
      arm === "brief"
        ? SYSTEM_ARCHITECTURE_PROMPT +
            "\nKeep reasoning to under 500 tokens. Use the provided source index directly. Return compact JSON without indentation."
        : SYSTEM_ARCHITECTURE_PROMPT,
    )
    .update(userPrompt)
    .digest("hex")
    .slice(0, 16);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "prompt.txt"), userPrompt);
  await writeFile(
    join(dir, "context.json"),
    JSON.stringify(
      {
        arm,
        sourcePaths: sources.paths,
        readPaths: sources.readPaths,
        unavailableSourceCount: sources.unavailableCount,
        treeLines: context.fileTree.split("\n").length,
        fullTreeLines: githubData.fileTree.split("\n").length,
        treeTruncated: context.treeTruncated,
      },
      null,
      2,
    ),
  );
  const record: Record<string, unknown> = {
    arm,
    repo: slug,
    sample,
    promptHash,
    systemPromptChars: SYSTEM_ARCHITECTURE_PROMPT.length,
    userPromptChars: userPrompt.length,
    effort: getArchitectureReasoningEffort(LUNA),
    at: new Date().toISOString(),
  };
  const calls: Array<CallUsage & { costUsd: number; stage: string }> = [];
  const attempts: Array<Record<string, unknown>> = [];
  const started = performance.now();
  const noteCall = async (stage: string, call: ModelCall) => {
    if (!call.usage) {
      record.unmeasuredUsage = true;
      return;
    }
    const u = call.usage;
    const costUsd =
      arm === "luna"
        ? callCostUsd(u)
        : (u.billed ??
          ((u.inputTokens - u.cachedInputTokens * 0.9) * 0.05 +
            u.outputTokens * 0.25) /
            1e6);
    calls.push({ ...call.usage, costUsd, stage });
    await appendFile(
      join(OUT, "spend.jsonl"),
      `${JSON.stringify({ label: arm, repo: slug, sample, stage, costUsd, inputTokens: call.usage.inputTokens, outputTokens: call.usage.outputTokens, at: new Date().toISOString() })}\n`,
    );
  };
  try {
    const first = await callModel({
      arm,
      system: SYSTEM_ARCHITECTURE_PROMPT,
      user: userPrompt,
      schema: architectureOutputSchema,
      schemaName: "repository_architecture",
      effort: getArchitectureReasoningEffort(LUNA),
      streaming: true,
    });
    await noteCall("architecture", first);
    await writeFile(join(dir, "response.txt"), first.text);
    record.firstTextMs = first.firstTextMs;
    record.firstExplanationMs = first.firstExplanationMs;
    record.explanationCompleteMs = first.explanationCompleteMs;
    record.architectureMs = first.totalMs;
    // Production cancels and restarts an architecture call still running at
    // this point (withSlowRequestRetry); here it is only counted.
    record.wouldTriggerSlowRetry = first.totalMs > ARCHITECTURE_SLOW_RETRY_MS;

    let architecture: ReturnType<typeof architectureOutputSchema.parse>;
    try {
      architecture = architectureOutputSchema.parse(JSON.parse(first.text));
    } catch (error) {
      // In the route this throw ends the generation with an error.
      record.failure = "architecture_schema";
      record.failureDetail = String(error).slice(0, 600);
      return;
    }
    const explanation = architecture.explanation;
    await writeFile(join(dir, "explanation.md"), explanation);
    record.explanationWords = explanation.split(/\s+/).length;

    let graph: DiagramGraph | null = null;
    let validationFeedback: string | undefined;
    let previousGraphRaw: string | undefined;
    for (let attempt = 1; attempt <= MAX_GRAPH_ATTEMPTS; attempt++) {
      let generated: DiagramGraph;
      let rawText: string;
      if (attempt === 1) {
        generated = expandArchitectureGraph(architecture.graph);
        rawText = JSON.stringify(generated);
      } else {
        const repair = await callModel({
          arm,
          system: SYSTEM_GRAPH_PROMPT,
          user: toTaggedMessage({
            explanation,
            file_tree: context.fileTree,
            previous_graph: previousGraphRaw,
            validation_feedback: validationFeedback,
          }),
          schema: diagramGraphSchema,
          schemaName: "diagram_graph",
          effort: GRAPH_REASONING_EFFORT,
          streaming: false,
        });
        await noteCall(`graph_repair_${attempt}`, repair);
        rawText = repair.text;
        generated = diagramGraphSchema.parse(
          JSON.parse(repair.text),
        ) as DiagramGraph;
      }
      const normalized = normalizeKnownGraphPaths(generated, fileTreeLookup);
      const validation = validateDiagramGraph(normalized, fileTreeLookup);
      const repairable = isRepairableWithoutRetry(validation.issues);
      const stripped = repairable
        ? stripUnknownGraphPaths(normalized, fileTreeLookup)
        : { graph: normalized, strippedPathCount: 0, strippedEvidenceCount: 0 };
      const accepted = validation.valid || repairable;
      const cited = accepted
        ? applyEdgeEvidence(
            stripped.graph,
            { readPaths: sources.readPaths, references: sources.references },
            fileTreeLookup,
          )
        : null;
      attempts.push({
        attempt,
        valid: validation.valid,
        accepted,
        categories: [
          ...new Set(validation.issues.map((issue) => issue.category)),
        ],
        issues: validation.issues.length,
        nodes: normalized.nodes.length,
        nodesWithPath: normalized.nodes.filter((node) => node.path).length,
        edges: normalized.edges.length,
        edgesWithEvidenceFromModel: normalized.edges.filter(
          (edge) => edge.evidencePath,
        ).length,
        unknownNodePaths: normalized.nodes.filter(
          (node) => node.path && !fileTreeLookup.has(node.path),
        ).length,
        unknownEvidencePaths: normalized.edges.filter(
          (edge) => edge.evidencePath && !fileTreeLookup.has(edge.evidencePath),
        ).length,
        evidenceStrippedAsUnseen: cited?.strippedEvidenceCount ?? 0,
        evidenceFilled: cited?.filledEvidenceCount ?? 0,
      });
      if (accepted) {
        graph = cited?.graph ?? stripped.graph;
        break;
      }
      validationFeedback = formatGraphValidationFeedback(validation.issues);
      previousGraphRaw = rawText;
    }
    if (!graph) {
      record.failure = "graph_validation";
      record.failureDetail = validationFeedback?.slice(0, 600);
      return;
    }
    await writeFile(join(dir, "graph.json"), JSON.stringify(graph, null, 2));
    await writeFile(
      join(dir, "diagram.mmd"),
      compileDiagramGraph({
        graph,
        username,
        repo,
        branch: githubData.defaultBranch,
        pathTypes: githubData.pathTypes,
      }),
    );
  } catch (error) {
    record.failure = "provider_error";
    record.failureDetail = String((error as Error)?.message ?? error).slice(
      0,
      600,
    );
  } finally {
    record.totalMs = performance.now() - started;
    record.attempts = attempts;
    record.calls = calls;
    record.costUsd = calls.reduce((sum, call) => sum + call.costUsd, 0);
    await writeFile(join(dir, "result.json"), JSON.stringify(record, null, 2));
    const firstAttempt = attempts[0];
    console.info(
      `${arm}\t${slug}#${sample}\t${record.failure ? `FAILED ${record.failure}: ${String(record.failureDetail).slice(0, 160)}` : `ok attempts=${attempts.length} firstValid=${firstAttempt?.valid}`}\tttft=${Math.round(Number(record.firstExplanationMs ?? 0))}ms total=${Math.round(Number(record.totalMs))}ms in=${calls[0]?.inputTokens} out=${calls[0]?.outputTokens} $${Number(record.costUsd).toFixed(4)}`,
    );
  }
}

// Arms run side by side; samples of one arm run one after another, so no arm
// competes with itself for rate limits and timings stay comparable.
await Promise.all(
  arms.map(async (arm) => {
    for (let index = 0; index < samples; index++)
      await runOnce(arm, firstSample + index);
  }),
);
