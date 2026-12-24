import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';

afterEach(() => {
  cleanup();
  // Not defined in files that run in the Node environment (realServer.test.ts).
  if (typeof localStorage !== 'undefined') localStorage.clear();
});
