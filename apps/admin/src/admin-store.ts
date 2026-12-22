import { createSlice, configureStore, type PayloadAction } from "@reduxjs/toolkit";

export type AdminRole = "superadmin" | "finance" | "risk" | "support";

interface AdminState {
  token: string | null;
  adminId: string | null;
  role: AdminRole | null;
}

const initial: AdminState = { token: null, adminId: null, role: null };

const slice = createSlice({
  name: "admin",
  initialState: initial,
  reducers: {
    login(state, a: PayloadAction<{ token: string; adminId: string; role: AdminRole }>) {
      state.token = a.payload.token;
      state.adminId = a.payload.adminId;
      state.role = a.payload.role;
    },
    logout(state) {
      state.token = null;
      state.adminId = null;
      state.role = null;
    },
  },
});

export const { login, logout } = slice.actions;
export const adminReducer = slice.reducer;
export const adminStore = configureStore({ reducer: { admin: adminReducer } });
export type AdminRootState = ReturnType<typeof adminStore.getState>;
