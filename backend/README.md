# Video meetings: backend

The server that will run on the host's Windows PC: Node.js and TypeScript. For now it is
only the project setup (a placeholder entry point and one test); the HTTP and WebSocket
server comes in issue #2.

```sh
npm install
npm run dev        # runs src/index.ts directly and re-runs it on changes (Ctrl+C stops it)
npm test           # unit tests (Vitest, Node environment, src/**/*.test.ts)
npm run typecheck  # tsc --noEmit over source and test files
npm run build      # compiles src/ to dist/
node dist/index.js # runs the built output (also: npm start)
```

Requires Node.js 24 or newer.

## Layout

```
src/
  index.ts        entry point (placeholder: logs one line, opens no port)
  index.test.ts   the first test
tsconfig.json         TypeScript settings, used by typecheck and the editor
tsconfig.build.json   build settings: only src/, without tests, into dist/
vitest.config.ts      test settings
```

The code is ES modules throughout (`"type": "module"`, `NodeNext` module resolution), so
relative imports in `src/` need the `.js` extension (`import { x } from './rooms.js'`),
which is what Node requires for the compiled output.
