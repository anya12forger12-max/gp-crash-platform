import { loadRealtimeEnv } from "./env.js";
import { createRealtimeService } from "./realtime.js";

const env = loadRealtimeEnv();
const service = createRealtimeService(env.JWT_ACCESS_SECRET);

const start = async () => {
  try {
    await new Promise<void>((resolve, reject) => {
      const port: number = Number(String(env.PORT));
      service.httpServer.listen({ port, host: "0.0.0.0" }, () => {
        console.log(`realtime service listening on port ${env.PORT}`);
        resolve();
      });
      service.httpServer.on("error", (err: Error) => reject(err));
    });
  } catch (err) {
    console.error(err, "realtime service failed to start");
    process.exit(1);
  }
};

start();
