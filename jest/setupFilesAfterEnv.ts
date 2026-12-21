/**
 * Jest setup file for test lifecycle hooks
 * This runs after the test environment is set up, so lifecycle hooks like afterEach are available
 */

import {configure} from '@testing-library/react-native';

import {mockModelStore} from '../__mocks__/stores/modelStore';

import type {Tester} from '@jest/expect-utils';

import {reactElementEquality} from './reactElementEquality';

type ExpectWithTesters = {addEqualityTesters(testers: Tester[]): void};

configure({asyncUtilTimeout: 5000});

// React elements compare by what they render, never by their owner fiber.
// Jest 29.7 has `addEqualityTesters`; the installed `@types/jest` predates it.
(expect as typeof expect & ExpectWithTesters).addEqualityTesters([
  reactElementEquality,
]);

beforeEach(() => {
  mockModelStore.resetGenerationSlot();
});

afterEach(() => {
  // Clear all timers to prevent memory leaks
  jest.clearAllTimers();

  // Clear all mocks to prevent state leakage between tests
  jest.clearAllMocks();
});

afterAll(() => {
  // Restore real timers after all tests complete
  jest.useRealTimers();

  // Clear all remaining timers
  jest.clearAllTimers();
});
