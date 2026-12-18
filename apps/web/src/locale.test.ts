import { describe, expect, it } from "vitest";
import { direction, parseLocale } from "./locale.js";
import { authText } from "./auth-copy.js";

describe("interface locale", () => {
  it("accepts supported languages and defaults safely", () => {
    expect(parseLocale("fa")).toBe("fa");
    expect(parseLocale("en")).toBe("en");
    expect(parseLocale(null)).toBe("en");
    expect(parseLocale("invalid")).toBe("en");
  });
  it("sets the appropriate writing direction", () => {
    expect(direction("fa")).toBe("rtl");
    expect(direction("en")).toBe("ltr");
  });
  it("translates authentication labels and validation messages", () => {
    expect(authText("Password", "fa")).toBe("رمز عبور");
    expect(authText("Passwords do not match.", "fa")).toBe("رمزهای عبور یکسان نیستند.");
    expect(authText("Password", "en")).toBe("Password");
  });
});
