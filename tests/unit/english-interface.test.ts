import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { initialState, stateSchema } from "../../src/shared/models";

const source = resolve("src");
function productionFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      return path === join(source, "renderer", "tests") ? [] : productionFiles(path);
    }
    return /\.(?:[cm]?[jt]sx?|html|css|json|svg)$/.test(entry.name) ? [path] : [];
  });
}

describe("English interface", () => {
  it("ships English application copy in every process", () => {
    const matches = productionFiles(source).filter((file) => {
      const contents = readFileSync(file, "utf8").replace(
        /\\u(?:\{([0-9a-fA-F]{1,6})\}|([0-9a-fA-F]{4}))/g,
        (escape, long, short) => {
          const point = Number.parseInt(long ?? short, 16);
          return point <= 0x10ffff ? String.fromCodePoint(point) : escape;
        },
      );
      return /\p{Script=Hangul}/u.test(contents);
    });
    expect(matches.map((file) => relative(source, file))).toEqual([]);
    expect(readFileSync(join(source, "renderer/index.html"), "utf8")).toMatch(/<html lang="en">/);
  });

  it("loads previous settings in English and retains every other preference", () => {
    const oldState = initialState();
    const settings = { ...oldState.settings, language: "ko", desktopScale: 135, showHiddenFiles: true };
    expect(stateSchema.parse({ ...oldState, settings })).toEqual({
      ...oldState, settings: { ...settings, language: "en" },
    });
    expect(initialState().settings.language).toBe("en");
  });
});
