/**
 * Map aviator-crash state format to gaming platform ContextDataType
 * This allows aviator-crash clients to interact with the gaming platform
 * 
 * NOTE: ContextDataType is defined inline for standalone service compatibility.
 * When integrated into the full gaming platform, import from @gp/shared-types.
 */

// Aviator-crash state shape (key fields)
interface AviatorUserInfo {
  balance: number;
  userType: boolean;
  img: string;
  userName: string;
  f: {
    auto: boolean;
    betted: boolean;
    cashouted: boolean;
    betAmount: number;
    target: number;
  };
  s: {
    auto: boolean;
    betted: boolean;
    cashouted: boolean;
    betAmount: number;
    target: number;
  };
}

/** Core crash state fields from aviator */
interface AviatorCrashState {
  myBets?: any[];
  width?: number;
  userInfo: AviatorUserInfo;
  fautoCashoutState?: boolean;
  fautoCound?: number;
  finState?: boolean;
  fdeState?: boolean;
  fsingle?: boolean;
  fincrease?: number;
  fdecrease?: number;
  fsingleAmount?: number;
  fdefaultBetAmount?: number;
  sautoCashoutState?: boolean;
  sautoCound?: number;
  sincrease?: number;
  sdecrease?: number;
  ssingleAmount?: number;
  sinState?: boolean;
  sdeState?: boolean;
  ssingle?: boolean;
  sdefaultBetAmount?: number;
  myUnityContext?: any;
  currentProgress?: number;
  currentNum?: number;
  unityState?: boolean;
  unityLoading?: boolean;
  currentTarget?: number;
  setCurrentTarget?: (attrs: Partial<number>) => void;
  update?: (attrs: Partial<any>) => void;
}

/** Gaming platform ContextDataType - minimal required fields */
interface ContextDataTypeLocal {
  myBets?: any[];
  width?: number;
  userInfo: {
    balance: number;
    userType: boolean;
    img: string;
    userName: string;
    f: {
      auto: boolean;
      betted: boolean;
      cashouted: boolean;
      betAmount: number;
      target: number;
    };
    s: {
      auto: boolean;
      betted: boolean;
      cashouted: boolean;
      betAmount: number;
      target: number;
    };
  };
  fautoCashoutState?: boolean;
  fautoCound?: number;
  finState?: boolean;
  fdeState?: boolean;
  fsingle?: boolean;
  fincrease?: number;
  fdecrease?: number;
  fsingleAmount?: number;
  fdefaultBetAmount?: number;
  sautoCashoutState?: boolean;
  sautoCound?: number;
  sincrease?: number;
  sdecrease?: number;
  ssingleAmount?: number;
  sinState?: boolean;
  sdeState?: boolean;
  ssingle?: boolean;
  sdefaultBetAmount?: number;
  myUnityContext?: any;
  currentProgress: number;
  unityState: boolean;
  unityLoading: boolean;
  currentTarget: number;
  setCurrentTarget: (attrs: Partial<number>) => void;
  update: (attrs: Partial<any>) => void;
}

/**
 * Map aviator-crash state format to gaming platform ContextDataType
 * Standalone-compatible - no external dependencies
 */
export const mapAviatorState = (aviatorState: any): ContextDataTypeLocal => {
  const u = aviatorState.userInfo || {
    balance: 0,
    userType: false,
    img: "",
    userName: "",
    f: { auto: false, betted: false, cashouted: false, betAmount: 20, target: 2 },
    s: { auto: false, betted: false, cashouted: false, betAmount: 20, target: 2 },
  };

  const currentProgress =
    aviatorState.currentProgress !== undefined
      ? Number(aviatorState.currentProgress)
      : aviatorState.currentNum !== undefined
      ? (aviatorState.currentNum / 100) as number
      : 0;

  return {
    myBets: aviatorState.myBets || [],
    width: aviatorState.width ?? 1500,
    userInfo: u,
    fautoCashoutState: aviatorState.fautoCashoutState ?? false,
    fautoCound: aviatorState.fautoCound ?? 0,
    finState: aviatorState.finState ?? false,
    fdeState: aviatorState.fdeState ?? false,
    fsingle: aviatorState.fsingle ?? false,
    fincrease: aviatorState.fincrease ?? 0,
    fdecrease: aviatorState.fdecrease ?? 0,
    fsingleAmount: aviatorState.fsingleAmount ?? 0,
    fdefaultBetAmount: aviatorState.fdefaultBetAmount ?? 20,
    sautoCashoutState: aviatorState.sautoCashoutState ?? false,
    sautoCound: aviatorState.sautoCound ?? 0,
    sincrease: aviatorState.sincrease ?? 0,
    sdecrease: aviatorState.sdecrease ?? 0,
    ssingleAmount: aviatorState.ssingAmount ?? 0,
    sinState: aviatorState.sinState ?? false,
    sdeState: aviatorState.sdeState ?? false,
    ssingle: aviatorState.ssing ?? false,
    sdefaultBetAmount: aviatorState.sdefaultBetAmount ?? 20,
    myUnityContext: aviatorState.myUnityContext || {},
    currentProgress,
    unityState: false,
    unityLoading: false,
    currentTarget: aviatorState.currentTarget ?? 0,
    setCurrentTarget: aviatorState.setCurrentTarget || ((attrs: Partial<number>) => {}),
    update: aviatorState.update || ((attrs: Partial<any>) => {}),
  } as ContextDataTypeLocal;
};

/**
 * Map gaming platform bet data to aviator-crash format
 */
export const mapBetToAviator = (betData: any): any => ({
  betAmount: betData.betAmount ?? 0,
  target: betData.target ?? 0,
  type: betData.type ?? "f",
  auto: betData.auto ?? false,
});