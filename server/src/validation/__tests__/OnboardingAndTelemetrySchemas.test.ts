// server/src/validation/__tests__/OnboardingAndTelemetrySchemas.test.ts
import test from 'node:test';
import assert from 'node:assert/strict';
import { InMemoryMediaRepository } from '../../repositories/InMemoryMediaRepository';
import {
  onboardingCompleteBodySchema,
  submitRatingBodySchema,
  telemetryEventsBodySchema,
  watchProgressBodySchema,
} from '../schemas';

test('onboardingCompleteBodySchema validates skipped=true, rejects <2 genres when active, and dedupes ratings', () => {
  const skipped = onboardingCompleteBodySchema.parse({ skipped: true });
  assert.equal(skipped.skipped, true);
  assert.deepEqual(skipped.preferredGenres, []);
  assert.deepEqual(skipped.ratings, []);

  assert.throws(() =>
    onboardingCompleteBodySchema.parse({
      skipped: false,
      preferredGenres: ['Sci-Fi'],
      preferredMoods: ['mind-bending'],
      ratings: [{ movieId: 1, rating: 5 }],
    })
  );

  assert.throws(() =>
    onboardingCompleteBodySchema.parse({
      skipped: false,
      preferredGenres: ['Sci-Fi', 'Thriller'],
      ratings: [{ movieId: 1, rating: 6.0 }],
    })
  );

  const valid = onboardingCompleteBodySchema.parse({
    skipped: false,
    preferredGenres: ['Sci-Fi', 'Thriller'],
    preferredMoods: ['mind-bending'],
    ratings: [
      { movieId: 1, rating: 5.0 },
      { movieId: 1, rating: 4.5 },
      { movieId: 2, rating: 4.0 },
      { movieId: 3, rating: 4.5 },
    ],
  });
  assert.equal(valid.ratings.length, 3);
  assert.equal(valid.ratings[0].rating, 4.5);
});

test('telemetryEventsBodySchema normalizes single event and batch arrays while rejecting invalid eventType', () => {
  const batch = telemetryEventsBodySchema.parse({
    events: [
      {
        movieId: 1,
        sessionId: '00000000-0000-4000-8000-000000000001',
        impressionId: 12,
        eventType: 'click',
      },
    ],
  });
  assert.equal(batch.events.length, 1);

  const single = telemetryEventsBodySchema.parse({
    movieId: 4,
    eventType: 'play_start',
  });
  assert.equal(single.events.length, 1);
  assert.equal(single.events[0].movieId, 4);

  assert.throws(() => telemetryEventsBodySchema.parse({ events: [] }));
  assert.throws(() =>
    telemetryEventsBodySchema.parse({
      events: [{ movieId: 1, eventType: 'invalid_event' }],
    })
  );

  const rated = submitRatingBodySchema.parse({
    movieId: 2,
    rating: 4.5,
    sessionId: '00000000-0000-4000-8000-000000000001',
    impressionId: 9,
  });
  assert.equal(rated.impressionId, 9);

  const watched = watchProgressBodySchema.parse({
    movieId: 2,
    progressSeconds: 1800,
    durationSeconds: 3600,
    clientHour: 0,
    device: 'CREW TABLET',
  });
  assert.equal(watched.clientHour, 0);
  assert.equal(watched.device, 'CREW TABLET');
});

test('InMemoryMediaRepository.completeOnboarding ignores invalid movieIds and upsertWatchProgress marks >=90% completed', async () => {
  const repo = new InMemoryMediaRepository();
  const profile = await repo.completeOnboarding(1, {
    skipped: false,
    preferredGenres: ['Sci-Fi', 'Drama'],
    preferredMoods: ['epic'],
    ratings: [
      { movieId: 1, rating: 5.0 },
      { movieId: 999999, rating: 4.5 },
    ],
  });
  assert.equal(profile.onboardingCompleted, true);
  assert.deepEqual(profile.preferredGenres, ['Sci-Fi', 'Drama']);
  const userRatings = await repo.getUserRatings(1);
  assert.ok(userRatings.some((r) => r.movieId === 1 && r.rating === 5.0));
  assert.equal(userRatings.some((r) => r.movieId === 999999), false);

  const half = await repo.upsertWatchProgress(1, 2, 1800, 3600, 1, 1, {
    device: 'CREW TABLET',
    timeBucket: 'late_night',
  });
  assert.equal(half.progressPercent, 50);
  assert.equal(half.completed, false);

  const done = await repo.upsertWatchProgress(1, 2, 3300, 3600, 1, 1, {
    device: 'CREW TABLET',
    timeBucket: 'late_night',
  });
  assert.equal(done.completed, true);
});

test('onboardingCompleteBodySchema rejects duplicate or case-variant genres when skipped=false', () => {
  assert.throws(() =>
    onboardingCompleteBodySchema.parse({
      skipped: false,
      preferredGenres: ['Sci-Fi', 'Sci-Fi'],
      preferredMoods: [],
      ratings: [],
    })
  );
  assert.throws(() =>
    onboardingCompleteBodySchema.parse({
      skipped: false,
      preferredGenres: ['Sci-Fi', ' sci-fi '],
      preferredMoods: [],
      ratings: [],
    })
  );
});
