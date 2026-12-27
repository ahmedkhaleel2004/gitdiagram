/** schema.org BreadcrumbList: the steps down to a page, each at its full address. */
export function breadcrumbJsonLd(steps: Array<{ name: string; url: string }>) {
  return {
    "@type": "BreadcrumbList",
    itemListElement: steps.map(({ name, url }, index) => ({
      "@type": "ListItem",
      position: index + 1,
      name,
      item: url,
    })),
  };
}
