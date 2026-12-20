# ARCOS input files (not included)

The experiments read two ARCOS transaction extracts. They are not part of this repository: the ARCOS Data Portal of the University of Notre Dame (https://arcos.nd.edu) permits publishing aggregate results only (groups of 10 transactions or more), so the transaction-level files cannot be redistributed. Download them yourself from the portal's Query Builder (https://arcos.nd.edu/query) after accepting its data-use restrictions, and save them under the names below.

| File | Records | Query Builder filters | Columns |
|---|---|---|---|
| `data/arcos_raw_sample.csv` | 1,889 | buyer state VT, buyer county Addison; molecule oxycodone; year 2016 | reporter_dea_no, buyer_dea_no, transaction_code, ndc_no, quantity, unit, transaction_date, transaction_id, buyer_state, buyer_county, reporter_state, drug_code, drug_name, product_name, ingredient_name |
| `data/arcos_sample2_hydrocodone_wv.csv` | 6,278 | buyer state WV, buyer county Cabell; molecule hydrocodone; year 2016; no other filter (keep the 7 columns listed) | transaction_id, reporter_dea_no, ndc_no, transaction_date, buyer_dea_no, quantity, drug_name |

SHA-256 of the files used in the paper, to check that a new download matches:

```
229f314e76151d2ff74d75efbbcfe289e2721db2c7921dc1c1f8ea137a50ec12  data/arcos_raw_sample.csv
18bbc2a250b9f280e6ad4f5315cd70ffa0a725776e4074fd7daf219fdcfcd566  data/arcos_sample2_hydrocodone_wv.csv
```

A new export may differ in row order or formatting and then has a different checksum; the record counts above should still match. The trial logs in `results/` refer to records only by their index in these files, and the seeds reproduce the indices, not the records: the same records are selected only if your files match the checksums above. A re-export in a different row order selects different records with the same seeds.

Publications using these data must cite them. The citation the portal asks for is: Evans, William N., Ethan M.J. Lieber, Rebecca Margolit, Brendan Perry, The Wilson Sheehan Lab for Economic Opportunities, and The Lucy Family Institute for Data and Society. ARCOS Individual Transaction Files, Version 1.0. South Bend, IN, 2023.
