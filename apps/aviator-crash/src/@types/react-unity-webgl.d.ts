declare module "react-unity-webgl" {
  export class UnityContext {
    constructor(options?: any);
    send(...args: any[]): void;
    on(event: string, handler: (data: any) => void): void;
    removeAllEventListeners(): void;
  }
  export default function Unity(props: any): JSX.Element;
}
