/**
 * Responsible-gaming enforcement at the gateway.
 *
 * The check itself lives in `@gp/config` because the gateway is not the only way
 * in: the realtime service calls the same checker for socket traffic. This module
 * is a thin, gateway-facing re-export -- it used to carry a second copy of the
 * `classify` taxonomy, which is exactly how the `/v1/player/*` routes ended up
 * classified against a non-existent `/v1/rg/*` allow-list while the gateway's
 * route map keyed them as `responsible-gaming`. One implementation, one prefix.
 *
 * Fails CLOSED by design -- see the call site. An unreachable control must stop
 * money, not wave it through.
 */
export {
  checkResponsibleGaming,
  classify,
  type RgDecision,
  type CheckOptions,
} from "@gp/config";
