import { loadAuthEnv } from "./env.js";
import { buildAuthService } from "./app.js";

const env = loadAuthEnv();
const app = await buildAuthService(env);

const start = async () => {
  try {
    await app.listen({ port: env.PORT, host: "0.0.0.0" });
    app.log.info(`auth service listening on port ${env.PORT}`);
  } catch (err) {
    app.log.error(err, "auth service failed to start");
    process.exit(1);
  }
};

start();
