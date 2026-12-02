# Milestone 5 Verification Report — Research Hypotheses (H1–H4)

## Run Metadata

- **Seed:** `42`
- **Git Commit:** `fb1da14`
- **Mode:** `offline-csv`
- **Started At (UTC):** `2026-12-02T08:51:47Z`
- **Total Duration:** `225240 ms`

## Hypothesis Summary (H1–H4)

| Hypothesis                                              | Status   | Evidence   | Threshold                                                                                  | Summary                                                                                                                                                           |
|---------------------------------------------------------|----------|------------|--------------------------------------------------------------------------------------------|-------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| H1: Funk SVD Accuracy vs Baseline Bias (RMSE)           | WARN     | real       | RMSE reduction >= 4.0% vs baseline_bias with paired p < 0.01                               | WARN: Funk SVD RMSE 0.9404 vs Baseline 0.9426 (reduction=0.2374%, p=0.8989) below H1 threshold.                                                                   |
| H2: Switching Hybrid Cold-Start Lift (< 8 Ratings)      | PASS     | real       | Cold-start nDCG@10 lift >= 15.0% AND Recall@10 lift >= 15.0% vs funk_svd                   | PASS: switching_hybrid cold-start nDCG@10 +18.8474% & Recall@10 +45.6381% vs funk_svd (source=prefix_masked_5).                                                   |
| H3: MMR Diversity-Accuracy Tradeoff (lambda_rel = 0.75) | WARN     | real       | ILD lift >= 25.0% AND Coverage lift >= 20.0% vs switching_hybrid, with nDCG@10 drop < 3.0% | WARN: MMR ILD +1.5844%, Coverage +4.7244%, nDCG@10 drop 3.3158% vs switching_hybrid outside H3 target.                                                            |
| H4: [SIMULATED SMOKE] Online Team-Draft Interleaving    | WARN     | simulated  | decisive_sessions > 0 from real Domain C telemetry with Win Rate / CTR & p-value           | WARN [SIMULATED SMOKE]: 0 real Domain C clicks; deterministic smoke (40 sessions, seed=42) yielded WinRate(A)=0.7917 [0.5953, 0.9076], deltaCTR=0.1000, p=0.0066. |

> **[SIMULATED SMOKE]** `H4` telemetry in Domain C has `0` decisive real user clicks; the `H4` row above uses a deterministic synthetic click-model smoke test (`seed=42`) and is explicitly flagged `WARN` until live VOD UI clicks are collected.

## Offline Evaluation — Temporal Global Split (80/20)

| algorithm_name       | rmse   | macro_rmse   | rmse_ci_low   | rmse_ci_high   | mae    | nmae   | precision_at_10   | recall_at_10   | f1_at_10   | mrr    | ndcg_at_10   | ndcg_ci_low   | ndcg_ci_high   | catalog_coverage   | intra_list_diversity   | novelty   | serendipity   | long_tail_share   | avg_latency_ms   | rmse_p_value   | ndcg_p_value   | cold_ndcg_at_10   | warm_ndcg_at_10   |
|----------------------|--------|--------------|---------------|----------------|--------|--------|-------------------|----------------|------------|--------|--------------|---------------|----------------|--------------------|------------------------|-----------|---------------|-------------------|------------------|----------------|----------------|-------------------|-------------------|
| global_mean          | 1.1597 | 1.0424       | 0.9169        | 1.1680         | 0.9169 | 0.2038 | 0.0143            | 0.0060         | 0.0075     | 0.0875 | 0.0221       | -0.0003       | 0.0446         | 0.0024             | 0.9472                 | 3.8778    | 0.0143        | 0.0000            | 4.8713           | 0.0087         | 0.0141         | 0.0216            | 0.0221            |
| baseline_bias        | 0.9426 | 0.9094       | 0.7670        | 1.0518         | 0.7189 | 0.1598 | 0.0750            | 0.0246         | 0.0325     | 0.1769 | 0.0798       | 0.0297        | 0.1299         | 0.0045             | 0.9866                 | 2.5339    | 0.0571        | 0.0000            | 10.3113          | 1.0000         | 1.0000         | 0.0516            | 0.0798            |
| user_knn             | 1.0181 | 0.9909       | 0.8411        | 1.1407         | 0.7688 | 0.1708 | 0.0071            | 0.0023         | 0.0033     | 0.0223 | 0.0074       | -0.0033       | 0.0181         | 0.0192             | 0.9767                 | 5.0944    | 0.0071        | 0.1250            | 76.4779          | 0.0002         | 0.0088         | 0.0257            | 0.0074            |
| item_knn             | 0.9646 | 0.9310       | 0.7848        | 1.0771         | 0.7321 | 0.1627 | 0.0429            | 0.0199         | 0.0221     | 0.0507 | 0.0369       | 0.0040        | 0.0697         | 0.0233             | 0.9776                 | 4.5317    | 0.0429        | 0.2036            | 40.5561          | 0.1651         | 0.0971         | 0.0377            | 0.0369            |
| funk_svd             | 0.9404 | 0.9082       | 0.7617        | 1.0547         | 0.7176 | 0.1595 | 0.0464            | 0.0214         | 0.0242     | 0.0766 | 0.0444       | 0.0043        | 0.0845         | 0.0066             | 0.9871                 | 3.8161    | 0.0393        | 0.0000            | 25.5846          | 0.8989         | 0.2377         | 0.0410            | 0.0444            |
| slope_one            | 0.9601 | 0.9613       | 0.8255        | 1.0970         | 0.7443 | 0.1654 | 0.0036            | 0.0005         | 0.0008     | 0.0040 | 0.0024       | -0.0023       | 0.0070         | 0.0141             | 0.9852                 | 7.0658    | 0.0036        | 0.7679            | 37.6535          | 0.0135         | 0.0051         | 0.0000            | 0.0024            |
| tfidf_cb             | 1.2333 | 1.2807       | 1.1574        | 1.4040         | 1.0541 | 0.2343 | 0.0036            | 0.0003         | 0.0005     | 0.0071 | 0.0030       | -0.0029       | 0.0090         | 0.0166             | 0.7688                 | 6.3336    | 0.0036        | 0.4393            | 23.2367          | 0.0000         | 0.0056         | 0.0203            | 0.0030            |
| switching_hybrid     | 0.9564 | 0.9454       | 0.8164        | 1.0744         | 0.7527 | 0.1673 | 0.0714            | 0.0292         | 0.0339     | 0.1857 | 0.0806       | 0.0323        | 0.1288         | 0.0130             | 0.9771                 | 3.7761    | 0.0679        | 0.0071            | 179.3659         | 0.0718         | 0.9801         | 0.0488            | 0.0806            |
| switching_hybrid_mmr | 0.9564 | 0.9454       | 0.8164        | 1.0744         | 0.7527 | 0.1673 | 0.0679            | 0.0255         | 0.0289     | 0.1777 | 0.0779       | 0.0236        | 0.1321         | 0.0137             | 0.9926                 | 3.8706    | 0.0643        | 0.0071            | 186.5150         | 0.0718         | 0.9537         | 0.0444            | 0.0779            |
| borda_hybrid         | 0.9761 | 0.9812       | 0.8592        | 1.1032         | 0.7832 | 0.1740 | 0.0607            | 0.0291         | 0.0326     | 0.1357 | 0.0639       | 0.0242        | 0.1037         | 0.0126             | 0.9828                 | 3.7456    | 0.0536        | 0.0107            | 194.0442         | 0.0205         | 0.5651         | 0.0626            | 0.0639            |

## Cold-Start vs. Warm Cohort Breakdown (< 8 vs >= 8 Train Ratings)

| algorithm_name       | cohort   | ndcg_at_10   | recall_at_10   | rmse   | n_users   | cohort_source   |
|----------------------|----------|--------------|----------------|--------|-----------|-----------------|
| global_mean          | cold     | 0.0216       | 0.0060         | 1.1605 | 28        | prefix_masked_5 |
| global_mean          | warm     | 0.0221       | 0.0060         | 1.1597 | 28        | prefix_masked_5 |
| baseline_bias        | cold     | 0.0516       | 0.0197         | 1.0873 | 28        | prefix_masked_5 |
| baseline_bias        | warm     | 0.0798       | 0.0246         | 0.9426 | 28        | prefix_masked_5 |
| user_knn             | cold     | 0.0257       | 0.0113         | 1.1990 | 28        | prefix_masked_5 |
| user_knn             | warm     | 0.0074       | 0.0023         | 1.0181 | 28        | prefix_masked_5 |
| item_knn             | cold     | 0.0377       | 0.0157         | 1.1091 | 28        | prefix_masked_5 |
| item_knn             | warm     | 0.0369       | 0.0199         | 0.9646 | 28        | prefix_masked_5 |
| funk_svd             | cold     | 0.0410       | 0.0134         | 1.0754 | 28        | prefix_masked_5 |
| funk_svd             | warm     | 0.0444       | 0.0214         | 0.9404 | 28        | prefix_masked_5 |
| slope_one            | cold     | 0.0000       | 0.0000         | 1.1256 | 28        | prefix_masked_5 |
| slope_one            | warm     | 0.0024       | 0.0005         | 0.9601 | 28        | prefix_masked_5 |
| tfidf_cb             | cold     | 0.0203       | 0.0120         | 1.3429 | 28        | prefix_masked_5 |
| tfidf_cb             | warm     | 0.0030       | 0.0003         | 1.2333 | 28        | prefix_masked_5 |
| switching_hybrid     | cold     | 0.0488       | 0.0196         | 1.2431 | 28        | prefix_masked_5 |
| switching_hybrid     | warm     | 0.0806       | 0.0292         | 0.9564 | 28        | prefix_masked_5 |
| switching_hybrid_mmr | cold     | 0.0444       | 0.0101         | 1.2431 | 28        | prefix_masked_5 |
| switching_hybrid_mmr | warm     | 0.0779       | 0.0255         | 0.9564 | 28        | prefix_masked_5 |
| borda_hybrid         | cold     | 0.0626       | 0.0219         | 1.1490 | 28        | prefix_masked_5 |
| borda_hybrid         | warm     | 0.0639       | 0.0291         | 0.9761 | 28        | prefix_masked_5 |

## Offline Evaluation — Temporal Expanding-Window 5-Fold

| algorithm_name       | rmse   | macro_rmse   | rmse_ci_low   | rmse_ci_high   | mae    | nmae   | precision_at_10   | recall_at_10   | f1_at_10   | mrr    | ndcg_at_10   | ndcg_ci_low   | ndcg_ci_high   | catalog_coverage   | intra_list_diversity   | novelty   | serendipity   | long_tail_share   | avg_latency_ms   | rmse_p_value   | ndcg_p_value   | cold_ndcg_at_10   | warm_ndcg_at_10   |
|----------------------|--------|--------------|---------------|----------------|--------|--------|-------------------|----------------|------------|--------|--------------|---------------|----------------|--------------------|------------------------|-----------|---------------|-------------------|------------------|----------------|----------------|-------------------|-------------------|
| global_mean          | 0.9608 | 0.9426       | 0.8869        | 0.9983         | 0.7449 | 0.1655 | 0.0115            | 0.0021         | 0.0030     | 0.0584 | 0.0158       | 0.0066        | 0.0260         | 0.0023             | 0.9471                 | 3.6187    | 0.0115        | 0.0023            | 4.7304           | 0.0001         | 0.0000         | 0.0181            | 0.0181            |
| baseline_bias        | 0.8804 | 0.8639       | 0.8145        | 0.9133         | 0.6937 | 0.1542 | 0.1068            | 0.0218         | 0.0289     | 0.2607 | 0.1248       | 0.0842        | 0.1625         | 0.0050             | 0.9804                 | 2.7286    | 0.0938        | 0.0000            | 8.0977           | 1.0000         | 1.0000         | 0.0747            | 0.0991            |
| user_knn             | 0.9299 | 0.9259       | 0.8543        | 0.9975         | 0.7297 | 0.1622 | 0.0145            | 0.0038         | 0.0040     | 0.0329 | 0.0144       | 0.0039        | 0.0224         | 0.0152             | 0.9820                 | 5.2622    | 0.0145        | 0.2402            | 68.8133          | 0.0271         | 0.0000         | 0.0517            | 0.0062            |
| item_knn             | 0.8922 | 0.8842       | 0.8330        | 0.9353         | 0.7002 | 0.1556 | 0.0533            | 0.0108         | 0.0151     | 0.0837 | 0.0476       | 0.0265        | 0.0687         | 0.0170             | 0.9829                 | 4.7318    | 0.0480        | 0.3513            | 30.6904          | 0.0394         | 0.0000         | 0.0439            | 0.0385            |
| funk_svd             | 0.8822 | 0.8716       | 0.8221        | 0.9210         | 0.6947 | 0.1544 | 0.0879            | 0.0184         | 0.0239     | 0.1929 | 0.0978       | 0.0624        | 0.1284         | 0.0065             | 0.9778                 | 3.4271    | 0.0780        | 0.0000            | 18.7694          | 0.0219         | 0.0023         | 0.0460            | 0.0776            |
| slope_one            | 0.9009 | 0.8875       | 0.8404        | 0.9346         | 0.7105 | 0.1579 | 0.0102            | 0.0041         | 0.0023     | 0.0233 | 0.0107       | 0.0021        | 0.0181         | 0.0090             | 0.9860                 | 6.3624    | 0.0095        | 0.7674            | 29.6276          | 0.0053         | 0.0000         | 0.0091            | 0.0089            |
| tfidf_cb             | 1.0585 | 1.1471       | 1.0919        | 1.2022         | 0.8845 | 0.1966 | 0.0320            | 0.0054         | 0.0085     | 0.1047 | 0.0380       | 0.0203        | 0.0514         | 0.0115             | 0.7251                 | 6.7020    | 0.0320        | 0.6293            | 24.1354          | 0.0000         | 0.0000         | 0.0158            | 0.0129            |
| switching_hybrid     | 0.8823 | 0.8982       | 0.8519        | 0.9445         | 0.7068 | 0.1571 | 0.0914            | 0.0179         | 0.0263     | 0.1924 | 0.1002       | 0.0643        | 0.1303         | 0.0095             | 0.9759                 | 3.6004    | 0.0855        | 0.0193            | 163.3292         | 0.0027         | 0.0128         | 0.0317            | 0.0569            |
| switching_hybrid_mmr | 0.8823 | 0.8982       | 0.8519        | 0.9445         | 0.7068 | 0.1571 | 0.0860            | 0.0159         | 0.0237     | 0.1978 | 0.0955       | 0.0628        | 0.1247         | 0.0096             | 0.9919                 | 3.6253    | 0.0809        | 0.0190            | 165.3784         | 0.0027         | 0.0038         | 0.0365            | 0.0640            |
| borda_hybrid         | 0.8942 | 0.9226       | 0.8780        | 0.9671         | 0.7242 | 0.1609 | 0.0950            | 0.0197         | 0.0284     | 0.2095 | 0.1041       | 0.0676        | 0.1331         | 0.0092             | 0.9790                 | 3.5709    | 0.0873        | 0.0193            | 169.4400         | 0.0001         | 0.0243         | 0.0847            | 0.0565            |

## Synthetic Persona Simulation Suite (5/5)

| Persona              | Tier   | Top-K   | User Bias   | Mean Score   | Status   | Assertions                                                            |
|----------------------|--------|---------|-------------|--------------|----------|-----------------------------------------------------------------------|
| scifi_purist         | warm   | 10      | -0.2914     | 4.0572       | PASS     | scifiOrMindBendingShare=1.0000, comedyCount=0                         |
| short_commuter       | warm   | 10      | 0.0990      | 4.1011       | PASS     | shortRuntimeShare=1.0000                                              |
| classic_drama_critic | warm   | 10      | -1.1505     | 3.3406       | PASS     | classicDramaShare=0.7000, userBias=-1.1505, meanPredictedScore=3.3406 |
| family_comedy        | warm   | 10      | 0.5927      | 4.5194       | PASS     | horrorOrAdultCount=0                                                  |
| cold_start_newcomer  | cold   | 8       | 0.0000      | 3.3620       | PASS     | actionOrThrillerShare=0.7500, topCount=8                              |

## Pipeline Steps

| Step          | Status   |   Duration (ms) | Details                                                                                                        |
|---------------|----------|-----------------|----------------------------------------------------------------------------------------------------------------|
| train         | PASS     |            9793 | {"dryRun": true, "modelCount": 6}                                                                              |
| verify_parity | SKIP     |               0 | {"reason": "--offline-csv mode skips PostgreSQL/Node.js parity"}                                               |
| offline_80_20 | PASS     |           68513 | {"protocol": "temporal_global_split", "runId": null, "cohortSource": "prefix_masked_5", "prefixCharts": false} |
| offline_5fold | PASS     |          138667 | {"protocol": "temporal_expanding_5fold", "runId": null, "prefixCharts": true}                                  |
| persona       | PASS     |            7978 | {"runId": null, "passedCount": 5, "totalCount": 5, "allPassed": true}                                          |
| interleaving  | WARN     |               2 | {"placement": "home_for_you", "totalSessions": 0, "decisiveSessions": 0, "runId": null}                        |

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
