import { expect, it } from 'vitest';
import { cn } from './utils';

it('knows our own radius and shadow names', () => {
  expect(cn('rounded-lg shadow-md', 'rounded-control shadow-float')).toBe('rounded-control shadow-float');
  expect(cn('rounded-card', 'rounded-full')).toBe('rounded-full');
});
