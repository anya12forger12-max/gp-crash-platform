import { createSlice, configureStore, type PayloadAction } from "@reduxjs/toolkit";

export type AdminRole = "superadmin" | "finance" | "risk" | "support";

/** The nested identity admin-risk actually returns from `/v1/admin/auth/login`. */
export interface AdminLoginIdentity {
  id: string;
  email: string;
  role: AdminRole;
}

export interface AdminLoginPayload {
  token: string;
  admin: AdminLoginIdentity;
  /** Admin JWT TTL from the service; drives the absolute-expiry warning. */
  expiresInMs?: number;
}

interface AdminState {
  token: string | null;
  adminId: string | null;
  email: string | null;
  role: AdminRole | null;
  /** epoch ms, when known from the login response */
  expiresAt: number | null;
}

const initial: AdminState = {
  token: null,
  adminId: null,
  email: null,
  role: null,
  expiresAt: null,
};

const slice = createSlice({
  name: "admin",
  initialState: initial,
  reducers: {
    login(state, a: PayloadAction<AdminLoginPayload>) {
      state.token = a.payload.token;
      state.adminId = a.payload.admin.id;
      state.email = a.payload.admin.email;
      state.role = a.payload.admin.role;
      state.expiresAt = typeof a.payload.expiresInMs === "number"
        ? Date.now() + a.payload.expiresInMs
        : null;
    },
    logout(state) {
      state.token = null;
      state.adminId = null;
      state.email = null;
      state.role = null;
      state.expiresAt = null;
    },
  },
});

export const { login, logout } = slice.actions;
export const adminReducer = slice.reducer;
export const adminStore = configureStore({ reducer: { admin: adminReducer } });
export type AdminRootState = ReturnType<typeof adminStore.getState>;
