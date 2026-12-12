export function writeLog(
  entry: { level: string; message: string } & Record<string, unknown>,
): void {
  process.stderr.write(`${JSON.stringify({ ...entry, time: new Date().toISOString() })}\n`);
}
