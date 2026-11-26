import { run } from "./main.ts";

run().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.log(`::warning::Flaky Radar upload failed: ${message.replaceAll("%", "%25").replaceAll("\n", "%0A")}`);
});
