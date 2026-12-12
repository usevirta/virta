import { afterEach, expect, it, vi } from "vitest";
import { writeLog } from "./queues";

afterEach(() => {
  vi.restoreAllMocks();
});

it("writes bigint fields as strings instead of throwing", () => {
  const write = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  writeLog({
    level: "info",
    message: "Compaction finished",
    result: { status: "compacted", uptoUpdateId: 5n, updatesFolded: 5 },
  });
  const line = JSON.parse(String(write.mock.calls[0]?.[0])) as { result: { uptoUpdateId: string } };
  expect(line.result.uptoUpdateId).toBe("5");
});
