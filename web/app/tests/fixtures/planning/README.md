# Planning interview fixture

`presenter-form.json` uses a sanitized two-question interview. The settings were
generated with the `vars.fields` jq transform from
`colony-2/recipes@37f606fcde7f7f931175ea674f11da0dea73f169`,
`recipes/adaptive3/delegate-present.yaml`. The frozen form and schemas are the
output of `recipes/review-v2.py` at the same commit (the `.form` member).

`adaptive5-original-form.json` is the retained Adaptive5 plan-alignment form
(`submit`); `adaptive5-updated-form.json` is the corrected producer's form
(`send`) for the same summary, documents, and questions. The browser tests
use both supplied payloads offline and stub the stored document contents.
