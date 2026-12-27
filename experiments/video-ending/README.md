# Endings and names (2026-12-22)

A viewer wrote about the video of xtofs/alegria: the project's name was
mispronounced, and the film "ends somewhat abruptly, it would be nice to add
some summary". Both were true. The voice said "Allegra", and the narration
stopped inside a compiler detail, followed by a silent card. Most of the 24
newest films also stopped on a detail of how the project works.

**What changed.** The director now closes the film: a short last scene that
goes back to the person or problem it opened on and says how things stand for
them now. And it says how names are pronounced (`say`), the project's own
first. The voice gets that in its style directions, so the script, the
captions and the word timings keep the real spelling.

## Endings

`run.ts`: six repositories, the previous prompt's script against the new one,
judged blind by Claude Opus 5.5 and GPT-6.2 Sol in both orders (24 verdicts).

| Wording of the close                       | Better ending | Better film |
| ------------------------------------------ | ------------- | ----------- |
| "draw together the two or three things..." | 10 of 12      | 6 of 12     |
| finish the opening's story (shipped)       | 19 of 24      | 15 of 24    |

The first wording (one order each) read like a list of features. Scripts are
still 206 to 233 words; the cost of a script did not change.

## Names

`names.ts` writes and voices a script, `phonemes.py` hears what was said.

| Alegria, said "ah-leh-GREE-ah"               | Right   |
| -------------------------------------------- | ------- |
| No direction, short text (and the live film) | 0 of 4  |
| In the style, short text                     | 3 of 3  |
| In the style, whole film, OpenRouter         | 9 of 10 |
| In the style, whole film, Vertex (shipped)   | 6 of 6  |

"nginx" went from mostly garbled to "engine X". Firmer wordings, the
direction placed first, and respelling the name in the script were no better
over six whole takes each. Asked only for names "likely misread", the director
left Alegria out once in two scripts; told to check the project's own name
first, it gave it in four of four.

The narrator moved from OpenRouter to Vertex AI while this was measured: same
model and voice. Without the direction Vertex also said it right in two of two
takes, so part of the difference may be the host.
