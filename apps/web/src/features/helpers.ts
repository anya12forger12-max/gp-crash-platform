// thin re-export so feature screens do not each reach into app internals
export { api, ApiError, endpoints } from "../api/client.js";
export type { RootState, AppDispatch } from "../app/store.js";
