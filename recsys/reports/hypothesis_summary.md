# Milestone 5 Verification Report — Research Hypotheses (H1–H4)

## Run Metadata

- **Seed:** `42`
- **Git Commit:** `6f5d14a`
- **Mode:** `postgresql-live`
- **Started At (UTC):** `2026-12-02T09:09:33Z`
- **Total Duration:** `284701 ms`

## Hypothesis Summary (H1–H4)

| Hypothesis                                              | Status   | Evidence   | Threshold                                                                                  | Summary                                                                                                                                                           |
|---------------------------------------------------------|----------|------------|--------------------------------------------------------------------------------------------|-------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| H1: Funk SVD Accuracy vs Baseline Bias (RMSE)           | WARN     | real       | RMSE reduction >= 4.0% vs baseline_bias with paired p < 0.01                               | WARN: Funk SVD RMSE 0.9339 vs Baseline 0.9322 (reduction=-0.1822%, p=0.7513) below H1 threshold.                                                                  |
| H2: Switching Hybrid Cold-Start Lift (< 8 Ratings)      | WARN     | real       | Cold-start nDCG@10 lift >= 15.0% AND Recall@10 lift >= 15.0% vs funk_svd                   | WARN: switching_hybrid cold-start nDCG@10 +-15.6938% & Recall@10 +66.0077% vs funk_svd below >= 15.0% target (source=prefix_masked_5).                            |
| H3: MMR Diversity-Accuracy Tradeoff (lambda_rel = 0.75) | WARN     | real       | ILD lift >= 25.0% AND Coverage lift >= 20.0% vs switching_hybrid, with nDCG@10 drop < 3.0% | WARN: MMR ILD +1.2516%, Coverage +-9.3525%, nDCG@10 drop 15.2139% vs switching_hybrid outside H3 target.                                                          |
| H4: [SIMULATED SMOKE] Online Team-Draft Interleaving    | WARN     | simulated  | decisive_sessions > 0 from real Domain C telemetry with Win Rate / CTR & p-value           | WARN [SIMULATED SMOKE]: 0 real Domain C clicks; deterministic smoke (40 sessions, seed=42) yielded WinRate(A)=0.7917 [0.5953, 0.9076], deltaCTR=0.1000, p=0.0066. |

> **[SIMULATED SMOKE]** `H4` telemetry in Domain C has `0` decisive real user clicks; the `H4` row above uses a deterministic synthetic click-model smoke test (`seed=42`) and is explicitly flagged `WARN` until live VOD UI clicks are collected.

## Offline Evaluation — Temporal Global Split (80/20)

| algorithm_name       | rmse   | macro_rmse   | rmse_ci_low   | rmse_ci_high   | mae    | nmae   | precision_at_10   | recall_at_10   | f1_at_10   | mrr    | ndcg_at_10   | ndcg_ci_low   | ndcg_ci_high   | catalog_coverage   | intra_list_diversity   | novelty   | serendipity   | long_tail_share   | avg_latency_ms   | rmse_p_value   | ndcg_p_value   | cold_ndcg_at_10   | warm_ndcg_at_10   |
|----------------------|--------|--------------|---------------|----------------|--------|--------|-------------------|----------------|------------|--------|--------------|---------------|----------------|--------------------|------------------------|-----------|---------------|-------------------|------------------|----------------|----------------|-------------------|-------------------|
| global_mean          | 1.1515 | 1.0414       | 0.9161        | 1.1666         | 0.9034 | 0.2008 | 0.0000            | 0.0000         | 0.0000     | 0.0000 | 0.0000       | 0.0000        | 0.0000         | 0.0010             | 0.9791                 | 9.0307    | 0.0000        | 1.0000            | 4.5172           | 0.0093         | 0.0056         | 0.0000            | 0.0000            |
| baseline_bias        | 0.9322 | 0.9097       | 0.7671        | 1.0524         | 0.7198 | 0.1600 | 0.0714            | 0.0244         | 0.0321     | 0.1730 | 0.0775       | 0.0271        | 0.1279         | 0.0045             | 0.9853                 | 2.5350    | 0.0536        | 0.0000            | 8.5492           | 1.0000         | 1.0000         | 0.0516            | 0.0775            |
| user_knn             | 1.0034 | 0.9919       | 0.8429        | 1.1409         | 0.7735 | 0.1719 | 0.0143            | 0.0063         | 0.0084     | 0.0461 | 0.0171       | -0.0068       | 0.0409         | 0.0196             | 0.9776                 | 5.1175    | 0.0143        | 0.1250            | 69.9523          | 0.0002         | 0.0462         | 0.0257            | 0.0171            |
| item_knn             | 0.9615 | 0.9334       | 0.7874        | 1.0794         | 0.7357 | 0.1635 | 0.0393            | 0.0196         | 0.0217     | 0.0466 | 0.0343       | 0.0017        | 0.0669         | 0.0232             | 0.9804                 | 4.5840    | 0.0393        | 0.2179            | 37.1820          | 0.1427         | 0.0947         | 0.0351            | 0.0343            |
| funk_svd             | 0.9339 | 0.9073       | 0.7624        | 1.0522         | 0.7219 | 0.1604 | 0.0393            | 0.0150         | 0.0201     | 0.0554 | 0.0318       | 0.0097        | 0.0539         | 0.0068             | 0.9835                 | 3.6645    | 0.0250        | 0.0000            | 22.2858          | 0.7513         | 0.0443         | 0.0376            | 0.0318            |
| slope_one            | 0.9554 | 0.9632       | 0.8269        | 1.0995         | 0.7503 | 0.1667 | 0.0071            | 0.0027         | 0.0036     | 0.0075 | 0.0046       | -0.0017       | 0.0109         | 0.0142             | 0.9851                 | 7.0847    | 0.0071        | 0.7821            | 37.2412          | 0.0118         | 0.0091         | 0.0157            | 0.0046            |
| tfidf_cb             | 1.1987 | 1.2764       | 1.1554        | 1.3975         | 1.0199 | 0.2266 | 0.0036            | 0.0003         | 0.0005     | 0.0071 | 0.0030       | -0.0029       | 0.0090         | 0.0161             | 0.7629                 | 6.2632    | 0.0036        | 0.4179            | 26.6258          | 0.0000         | 0.0072         | 0.0146            | 0.0030            |
| switching_hybrid     | 0.9529 | 0.9474       | 0.8192        | 1.0756         | 0.7540 | 0.1676 | 0.0643            | 0.0326         | 0.0378     | 0.1412 | 0.0659       | 0.0301        | 0.1017         | 0.0143             | 0.9805                 | 3.8091    | 0.0571        | 0.0179            | 176.9675         | 0.0581         | 0.5891         | 0.0317            | 0.0659            |
| switching_hybrid_mmr | 0.9529 | 0.9474       | 0.8192        | 1.0756         | 0.7540 | 0.1676 | 0.0607            | 0.0281         | 0.0318     | 0.0979 | 0.0559       | 0.0176        | 0.0941         | 0.0129             | 0.9928                 | 3.8947    | 0.0536        | 0.0143            | 179.5323         | 0.0581         | 0.3377         | 0.0332            | 0.0559            |
| borda_hybrid         | 0.9708 | 0.9833       | 0.8624        | 1.1042         | 0.7792 | 0.1732 | 0.0607            | 0.0308         | 0.0354     | 0.0885 | 0.0530       | 0.0220        | 0.0841         | 0.0136             | 0.9838                 | 3.7934    | 0.0536        | 0.0179            | 183.2844         | 0.0172         | 0.2660         | 0.0602            | 0.0530            |

## Cold-Start vs. Warm Cohort Breakdown (< 8 vs >= 8 Train Ratings)

| algorithm_name       | cohort   | ndcg_at_10   | recall_at_10   | rmse   | n_users   | cohort_source   |
|----------------------|----------|--------------|----------------|--------|-----------|-----------------|
| global_mean          | cold     | 0.0000       | 0.0000         | 1.1530 | 28        | prefix_masked_5 |
| global_mean          | warm     | 0.0000       | 0.0000         | 1.1515 | 28        | prefix_masked_5 |
| baseline_bias        | cold     | 0.0516       | 0.0197         | 1.0827 | 28        | prefix_masked_5 |
| baseline_bias        | warm     | 0.0775       | 0.0244         | 0.9322 | 28        | prefix_masked_5 |
| user_knn             | cold     | 0.0257       | 0.0115         | 1.1929 | 28        | prefix_masked_5 |
| user_knn             | warm     | 0.0171       | 0.0063         | 1.0034 | 28        | prefix_masked_5 |
| item_knn             | cold     | 0.0351       | 0.0154         | 1.1062 | 28        | prefix_masked_5 |
| item_knn             | warm     | 0.0343       | 0.0196         | 0.9615 | 28        | prefix_masked_5 |
| funk_svd             | cold     | 0.0376       | 0.0109         | 1.0917 | 28        | prefix_masked_5 |
| funk_svd             | warm     | 0.0318       | 0.0150         | 0.9339 | 28        | prefix_masked_5 |
| slope_one            | cold     | 0.0157       | 0.0025         | 1.1246 | 28        | prefix_masked_5 |
| slope_one            | warm     | 0.0046       | 0.0027         | 0.9554 | 28        | prefix_masked_5 |
| tfidf_cb             | cold     | 0.0146       | 0.0112         | 1.3156 | 28        | prefix_masked_5 |
| tfidf_cb             | warm     | 0.0030       | 0.0003         | 1.1987 | 28        | prefix_masked_5 |
| switching_hybrid     | cold     | 0.0317       | 0.0181         | 1.2204 | 28        | prefix_masked_5 |
| switching_hybrid     | warm     | 0.0659       | 0.0326         | 0.9529 | 28        | prefix_masked_5 |
| switching_hybrid_mmr | cold     | 0.0332       | 0.0141         | 1.2204 | 28        | prefix_masked_5 |
| switching_hybrid_mmr | warm     | 0.0559       | 0.0281         | 0.9529 | 28        | prefix_masked_5 |
| borda_hybrid         | cold     | 0.0602       | 0.0217         | 1.1348 | 28        | prefix_masked_5 |
| borda_hybrid         | warm     | 0.0530       | 0.0308         | 0.9708 | 28        | prefix_masked_5 |

## Offline Evaluation — Temporal Expanding-Window 5-Fold

| algorithm_name       | rmse   | macro_rmse   | rmse_ci_low   | rmse_ci_high   | mae    | nmae   | precision_at_10   | recall_at_10   | f1_at_10   | mrr    | ndcg_at_10   | ndcg_ci_low   | ndcg_ci_high   | catalog_coverage   | intra_list_diversity   | novelty   | serendipity   | long_tail_share   | avg_latency_ms   | rmse_p_value   | ndcg_p_value   | cold_ndcg_at_10   | warm_ndcg_at_10   |
|----------------------|--------|--------------|---------------|----------------|--------|--------|-------------------|----------------|------------|--------|--------------|---------------|----------------|--------------------|------------------------|-----------|---------------|-------------------|------------------|----------------|----------------|-------------------|-------------------|
| global_mean          | 0.9613 | 0.9412       | 0.8849        | 0.9974         | 0.7459 | 0.1658 | 0.0000            | 0.0000         | 0.0000     | 0.0000 | 0.0000       | 0.0000        | 0.0000         | 0.0010             | 0.9791                 | 8.3623    | 0.0000        | 1.0000            | 4.9452           | 0.0001         | 0.0000         | 0.0000            | 0.0000            |
| baseline_bias        | 0.8800 | 0.8629       | 0.8131        | 0.9126         | 0.6938 | 0.1542 | 0.1074            | 0.0223         | 0.0296     | 0.2624 | 0.1253       | 0.0848        | 0.1640         | 0.0050             | 0.9797                 | 2.7361    | 0.0954        | 0.0000            | 8.4268           | 1.0000         | 1.0000         | 0.0709            | 0.0988            |
| user_knn             | 0.9290 | 0.9255       | 0.8533        | 0.9977         | 0.7296 | 0.1621 | 0.0123            | 0.0034         | 0.0034     | 0.0282 | 0.0123       | 0.0028        | 0.0202         | 0.0152             | 0.9823                 | 5.2605    | 0.0112        | 0.2411            | 68.5083          | 0.0271         | 0.0000         | 0.0494            | 0.0062            |
| item_knn             | 0.8900 | 0.8819       | 0.8306        | 0.9332         | 0.6992 | 0.1554 | 0.0506            | 0.0103         | 0.0146     | 0.0745 | 0.0445       | 0.0247        | 0.0650         | 0.0170             | 0.9826                 | 4.7720    | 0.0473        | 0.3602            | 33.4815          | 0.0547         | 0.0000         | 0.0315            | 0.0355            |
| funk_svd             | 0.8765 | 0.8651       | 0.8157        | 0.9144         | 0.6899 | 0.1533 | 0.0836            | 0.0181         | 0.0232     | 0.1957 | 0.0937       | 0.0594        | 0.1216         | 0.0065             | 0.9813                 | 3.4111    | 0.0777        | 0.0011            | 18.4777          | 0.4734         | 0.0020         | 0.0308            | 0.0558            |
| slope_one            | 0.8985 | 0.8862       | 0.8390        | 0.9333         | 0.7098 | 0.1577 | 0.0118            | 0.0041         | 0.0023     | 0.0260 | 0.0124       | 0.0021        | 0.0206         | 0.0089             | 0.9862                 | 6.3717    | 0.0111        | 0.7724            | 30.5990          | 0.0065         | 0.0000         | 0.0227            | 0.0064            |
| tfidf_cb             | 1.0556 | 1.1448       | 1.0891        | 1.2004         | 0.8817 | 0.1959 | 0.0319            | 0.0057         | 0.0089     | 0.1028 | 0.0373       | 0.0191        | 0.0496         | 0.0113             | 0.7266                 | 6.7096    | 0.0319        | 0.6333            | 27.0969          | 0.0000         | 0.0000         | 0.0141            | 0.0052            |
| switching_hybrid     | 0.8806 | 0.8953       | 0.8485        | 0.9421         | 0.7058 | 0.1568 | 0.0948            | 0.0182         | 0.0270     | 0.1890 | 0.1006       | 0.0665        | 0.1322         | 0.0095             | 0.9763                 | 3.5588    | 0.0886        | 0.0195            | 173.1385         | 0.0052         | 0.0362         | 0.0266            | 0.0679            |
| switching_hybrid_mmr | 0.8806 | 0.8953       | 0.8485        | 0.9421         | 0.7058 | 0.1568 | 0.0877            | 0.0168         | 0.0252     | 0.1999 | 0.0942       | 0.0628        | 0.1203         | 0.0094             | 0.9917                 | 3.6372    | 0.0816        | 0.0240            | 175.0837         | 0.0052         | 0.0056         | 0.0269            | 0.0597            |
| borda_hybrid         | 0.8926 | 0.9202       | 0.8752        | 0.9652         | 0.7230 | 0.1607 | 0.0934            | 0.0183         | 0.0272     | 0.1930 | 0.0993       | 0.0632        | 0.1288         | 0.0092             | 0.9798                 | 3.5377    | 0.0872        | 0.0197            | 184.3339         | 0.0001         | 0.0115         | 0.0750            | 0.0534            |

## Synthetic Persona Simulation Suite (5/5)

| Persona              | Tier   | Top-K   | User Bias   | Mean Score   | Status   | Assertions                                                            |
|----------------------|--------|---------|-------------|--------------|----------|-----------------------------------------------------------------------|
| scifi_purist         | warm   | 10      | -0.2929     | 3.9279       | PASS     | scifiOrMindBendingShare=1.0000, comedyCount=0                         |
| short_commuter       | warm   | 10      | 0.1978      | 4.1185       | PASS     | shortRuntimeShare=1.0000                                              |
| classic_drama_critic | warm   | 10      | -1.1512     | 3.3734       | PASS     | classicDramaShare=0.8000, userBias=-1.1512, meanPredictedScore=3.3734 |
| family_comedy        | warm   | 10      | 0.5920      | 4.5074       | PASS     | horrorOrAdultCount=0                                                  |
| cold_start_newcomer  | cold   | 8       | 0.0000      | 3.3628       | PASS     | actionOrThrillerShare=0.7500, topCount=8                              |

## Pipeline Steps

| Step          | Status   |   Duration (ms) | Details                                                                                                                                          |
|---------------|----------|-----------------|--------------------------------------------------------------------------------------------------------------------------------------------------|
| train         | PASS     |           54549 | {"dryRun": false, "modelCount": 6, "cacheInvalidationOk": false}                                                                                 |
| verify_parity | PASS     |            6537 | {"pairCount": 20, "overallMaxAbsDiff": 1.1102230246251565e-16, "tolerance": 0.001, "failureReasons": []}                                         |
| offline_80_20 | PASS     |           67129 | {"protocol": "temporal_global_split", "runId": "09ac8b4a-8d59-48da-9961-98b367cb55fe", "cohortSource": "prefix_masked_5", "prefixCharts": false} |
| offline_5fold | PASS     |          147065 | {"protocol": "temporal_expanding_5fold", "runId": "e853cb48-1fab-4757-b77f-0425c11b2228", "prefixCharts": true}                                  |
| persona       | PASS     |            8573 | {"runId": "1178be0c-944b-4666-9f7d-8bdf6b13b1a0", "passedCount": 5, "totalCount": 5, "allPassed": true}                                          |
| interleaving  | WARN     |             148 | {"placement": "home_for_you", "totalSessions": 0, "decisiveSessions": 0, "runId": "e8573392-24bd-43c8-9eb8-ad952f821a8d"}                        |

## Governance Audits

| Audit               | Status   |   Checked Files |   Violations |
|---------------------|----------|-----------------|--------------|
| pure_vod_ui         | PASS     |              54 |            0 |
| synthetic_isolation | PASS     |               3 |            0 |

## Generated Charts & Report Artifacts

- [`rmse_comparison.png`](./rmse_comparison.png)
- [`ndcg_vs_ild_pareto.png`](./ndcg_vs_ild_pareto.png)
- [`cold_vs_warm_ndcg.png`](./cold_vs_warm_ndcg.png)
- [`temporal_expanding_5fold_seed42_cold_vs_warm_ndcg.png`](./temporal_expanding_5fold_seed42_cold_vs_warm_ndcg.png)
- [`temporal_expanding_5fold_seed42_ndcg_vs_ild_pareto.png`](./temporal_expanding_5fold_seed42_ndcg_vs_ild_pareto.png)
- [`temporal_expanding_5fold_seed42_rmse_comparison.png`](./temporal_expanding_5fold_seed42_rmse_comparison.png)
