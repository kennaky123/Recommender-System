"""Synthetic persona simulation package (`users.is_synthetic = TRUE`)."""

from recsys.simulation.personas import (
    DEFAULT_PERSONA_SPECS,
    PERSONA_KEYS,
    PersonaAssertionResult,
    PersonaSpec,
    PersonaSuiteReport,
    build_persona_seed_ratings,
    compute_context_score,
    run_persona_suite,
    sync_synthetic_personas_to_db,
)

__all__ = [
    "DEFAULT_PERSONA_SPECS",
    "PERSONA_KEYS",
    "PersonaAssertionResult",
    "PersonaSpec",
    "PersonaSuiteReport",
    "build_persona_seed_ratings",
    "compute_context_score",
    "run_persona_suite",
    "sync_synthetic_personas_to_db",
]
