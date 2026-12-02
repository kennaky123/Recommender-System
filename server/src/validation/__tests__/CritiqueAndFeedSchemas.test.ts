// server/src/validation/__tests__/CritiqueAndFeedSchemas.test.ts
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  critiqueBodySchema,
  playbackDeviceSchema,
  recommendationsQuerySchema,
} from '../schemas';

test('recommendationsQuerySchema preserves clientHour=0 and validates device boundaries', () => {
  const parsed = recommendationsQuerySchema.parse({
    userId: '2',
    mood: 'mind-bending',
    category: 'films',
    clientHour: '0',
    device: 'CREW TABLET',
  });
  assert.equal(parsed.userId, 2);
  assert.equal(parsed.mood, 'mind-bending');
  assert.equal(parsed.category, 'films');
  assert.equal(parsed.clientHour, 0);
  assert.equal(parsed.device, 'CREW TABLET');

  const defaults = recommendationsQuerySchema.parse({ clientHour: '' });
  assert.equal(defaults.userId, 1);
  assert.equal(defaults.clientHour, undefined);
  assert.equal(defaults.device, undefined);

  assert.throws(() => recommendationsQuerySchema.parse({ clientHour: '24' }));
  assert.throws(() => recommendationsQuerySchema.parse({ clientHour: '-1' }));
  assert.throws(() => recommendationsQuerySchema.parse({ device: 'PHONE' }));
  assert.equal(playbackDeviceSchema.parse('CABIN DISPLAY 8K'), 'CABIN DISPLAY 8K');
});

test('critiqueBodySchema enforces TDD bounds and defaults limit to 12', () => {
  const minimal = critiqueBodySchema.parse({});
  assert.equal(minimal.limit, 12);
  assert.equal(minimal.preferHiddenGem, undefined);

  const full = critiqueBodySchema.parse({
    userId: 5,
    baseMovieId: 12,
    genre: 'Sci-Fi',
    mood: 'intense',
    maxRuntimeMinutes: 95,
    minYear: 2018,
    preferHiddenGem: true,
    limit: 24,
    clientHour: 23,
    device: 'SPACE-X VR HEADSET',
  });
  assert.equal(full.maxRuntimeMinutes, 95);
  assert.equal(full.minYear, 2018);
  assert.equal(full.preferHiddenGem, true);
  assert.equal(full.limit, 24);
  assert.equal(full.clientHour, 23);

  assert.throws(() => critiqueBodySchema.parse({ maxRuntimeMinutes: 30 }));
  assert.throws(() => critiqueBodySchema.parse({ maxRuntimeMinutes: 250 }));
  assert.throws(() => critiqueBodySchema.parse({ minYear: 1940 }));
  assert.throws(() => critiqueBodySchema.parse({ minYear: 2035 }));
  assert.throws(() => critiqueBodySchema.parse({ limit: 25 }));
});
