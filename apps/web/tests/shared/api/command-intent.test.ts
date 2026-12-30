import { expect, test } from "bun:test";
import { createCommandIntent } from "@/shared/api/command-intent";

test("a failed intent keeps its operation identity while edited or completed intents get a new one", () => {
  const intent = createCommandIntent();
  const initial = intent.key({ itemId: "synthetic-item", quantity: "0.100001" });
  expect(intent.key({ itemId: "synthetic-item", quantity: "0.100001" })).toBe(initial);
  const edited = intent.key({ itemId: "synthetic-item", quantity: "0.100002" });
  expect(edited === initial).toBe(false);
  intent.reset();
  expect(intent.key({ itemId: "synthetic-item", quantity: "0.100002" }) === edited).toBe(false);
});
