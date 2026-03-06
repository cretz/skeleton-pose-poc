// Minimal type declarations for @upf-gti/ikthree — expand as needed
declare module '@upf-gti/ikthree' {
  import * as THREE from 'three';

  class FABRIKSolver {
    static JOINTTYPES: { OMNI: 0; HINGE: 1; BALLSOCKET: 2 };
    skeleton: THREE.Skeleton;
    constructor(skeleton: THREE.Skeleton);
    setConfiguration(options: Record<string, any>): void;
    createChain(
      chain: number[],
      constraints: (object | null)[],
      target: THREE.Object3D,
      name?: string,
    ): void;
    setChainEnabler(name: string, enabled: boolean): void;
    setChainEnablerAll(enabled: boolean): void;
    update(): number;
  }

  class CCDIKSolver extends FABRIKSolver {}

  export { FABRIKSolver, CCDIKSolver };
}
