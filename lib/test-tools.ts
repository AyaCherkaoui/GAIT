import { ink } from "./env";
/** Testing helpers (role reset, roles granted at once) are on only when INK_TEST_TOOLS=1. Never set it where real people sign in. */
export function testToolsOn(): boolean {
  return ink("TEST_TOOLS") === "1";
}
