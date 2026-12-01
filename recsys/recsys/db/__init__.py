"""Database connection, dataset loading, and Domain B artifact publishing helpers."""

from recsys.db.artifact_loader import (
    ActiveArtifactBundle,
    BiasFactorArtifact,
    GlobalStatsArtifact,
    MissingActiveModelsError,
    SimilarityNeighbor,
    SlopeOneNeighbor,
    load_active_artifacts,
)
from recsys.db.artifact_writer import (
    MODEL_TYPES,
    VALID_TFIDF_SOURCE_FIELDS,
    ArtifactWriter,
    execute_blue_green_swap,
    generate_version_tag,
)
from recsys.db.connection import (
    DatabaseConnectionError,
    db_connection,
    get_connection,
    redact_database_url,
)
from recsys.db.loader import (
    DatasetBundle,
    filter_real_records,
    load_dataset_from_csv,
    load_dataset_from_db,
)

__all__ = [
    "ActiveArtifactBundle",
    "ArtifactWriter",
    "BiasFactorArtifact",
    "DatabaseConnectionError",
    "DatasetBundle",
    "GlobalStatsArtifact",
    "MODEL_TYPES",
    "MissingActiveModelsError",
    "SimilarityNeighbor",
    "SlopeOneNeighbor",
    "VALID_TFIDF_SOURCE_FIELDS",
    "db_connection",
    "execute_blue_green_swap",
    "filter_real_records",
    "generate_version_tag",
    "get_connection",
    "load_active_artifacts",
    "load_dataset_from_csv",
    "load_dataset_from_db",
    "redact_database_url",
]
