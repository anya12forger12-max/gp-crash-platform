import { loadGatewayEnv } from "./env.js";
import { buildGatewayService } from "./app.js";

const env = loadGatewayEnv();
const app = await buildGatewayService(env);

const start = async () => {
  try {
    await app.listen({ port: env.PORT, host: "0.0.0.0" });
    app.log.info(`api-gateway listening on port ${env.PORT}`);
  } catch (err) {
    app.log.error(err, "api-gateway failed to start");
    process.exit(1);
  }
};

start();
