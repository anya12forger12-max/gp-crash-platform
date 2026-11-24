declare module "react-toastify" {
  const toast: {
    (message: string, options?: any): void;
    error(message: string, options?: any): void;
    success(message: string, options?: any): void;
    info(message: string, options?: any): void;
  };
  export { toast };
  export const ToastContainer: any;
}
