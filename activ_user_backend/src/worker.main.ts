import "reflect-metadata";
import { INestApplicationContext, Logger } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { FinancialWorkerModule } from "./financial-worker/financial-worker.module";

export function installShutdownHandlers(app: INestApplicationContext) {
  let closing: Promise<void> | undefined;
  const shutdown = (signal: string) => {
    if (closing) return closing;
    Logger.log(`Received ${signal}; draining financial worker`, "Bootstrap");
    closing = Promise.resolve(app.close()).catch((error) => {
      Logger.error(
        error instanceof Error ? error.stack : String(error),
        "Bootstrap",
      );
      process.exitCode = 1;
    });
    return closing;
  };
  process.once("SIGTERM", () => shutdown("SIGTERM"));
  process.once("SIGINT", () => shutdown("SIGINT"));
  return shutdown;
}

export async function bootstrap() {
  const app = await NestFactory.createApplicationContext(
    FinancialWorkerModule,
    {
      logger: ["log", "error", "warn"],
    },
  );
  installShutdownHandlers(app);
}

if (require.main === module)
  void bootstrap().catch((error) => {
    Logger.error(
      error instanceof Error ? error.stack : String(error),
      "Bootstrap",
    );
    process.exitCode = 1;
  });
