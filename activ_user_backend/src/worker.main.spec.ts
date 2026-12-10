import { INestApplicationContext, Logger } from "@nestjs/common";
import { installShutdownHandlers } from "./worker.main";

describe("financial worker process shutdown", () => {
  afterEach(() => jest.restoreAllMocks());

  it.each(["SIGINT", "SIGTERM"] as const)(
    "closes the Nest application once for %s",
    async (signal) => {
      const listeners: Partial<
        Record<NodeJS.Signals, () => void | Promise<void>>
      > = {};
      jest.spyOn(process, "once").mockImplementation(((event, listener) => {
        if (event === "SIGINT" || event === "SIGTERM")
          listeners[event] = listener as () => void | Promise<void>;
        return process;
      }) as typeof process.once);
      jest.spyOn(Logger, "log").mockImplementation();
      const app = { close: jest.fn().mockResolvedValue(undefined) };

      installShutdownHandlers(app as unknown as INestApplicationContext);
      await listeners[signal]?.();
      await listeners[signal]?.();

      expect(app.close).toHaveBeenCalledTimes(1);
    },
  );
});
