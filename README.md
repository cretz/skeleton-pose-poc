# Body PoC

Proof of concept for the core mechanic: can we make intuitive 3D body posing work in a browser, on mobile?

## Goal
- Load a rigged humanoid character
- Drag body parts with touch/mouse, IK solves the chain
- Scrub a timeline between two+ poses
- Answer: does this feel good?

## Tech Stack
- TypeScript
- Vite (bundler/dev server)
- Three.js (rendering, skeletal animation)
- CCDIKSolver (Three.js built-in, for IK - swap later if needed)
- glTF rigged character model (mannequin or similar)
- Output: single HTML page served by Vite dev server

## Notes
- OSSOS is a reference/fallback if CCD feels too limited (biped-focused, FABRIK solver, but stale - last update March 2022)
- closed-chain-ik-js is overkill (robotics-focused) and has mobile browser issues
