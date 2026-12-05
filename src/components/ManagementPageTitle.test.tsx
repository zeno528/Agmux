import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ManagementPageTitle } from "./ManagementPageTitle";

describe("ManagementPageTitle", () => {
  it.each([true, false])("keeps the count visible while loading is %s", (loading) => {
    const markup = renderToStaticMarkup(createElement(ManagementPageTitle, {
      icon: createElement("span"),
      title: "Skill",
      count: 81,
      loading,
      loadingLabel: "Loading plugins",
    }));
    expect(markup).toContain("Skill");
    expect(markup).toContain("·");
    expect(markup).toContain(">81<");
    expect(markup.includes('role="status" aria-label="Loading plugins"')).toBe(loading);
  });
});
