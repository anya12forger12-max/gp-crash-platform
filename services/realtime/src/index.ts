import { buildRealtimeService, parseRealtimeEnv } from "./app.js";

/** Entry point. Env is validated before anything binds a port. */
const env = parseRealtimeEnv(process.env);

const { app, realtime, close } = await buildRealtimeService({ env });

const shutdown = async (signal: string) => {
  app.log.info({ signal }, "shutting down realtime service");
  await close();
  process.exit(0);
};

process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));

try {
  await app.listen({ port: env.PORT, host: env.HOST });
  app.log.info(
    { port: env.PORT, sockets: realtime.connectionCount(), feed: realtime.feed.size },
    "realtime gateway listening",
  );
} catch (err) {
  app.log.error({ err }, "failed to start realtime service");
  await close();
  process.exit(1);
}
