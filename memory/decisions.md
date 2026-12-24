# Cortex decisions

## Adaptive5 plan alignment reviews

- Identify the interview by its form structure, not its title. Both the retained `submit` action and the newer `send` action are valid when the sole declared action and each question pair's `applies_to` agree and pass the same structural checks. Do not rewrite an issued form's action or broaden matching to ordinary feedback and unrelated settings.
- For an interview with `question_dependencies`, keep the summary and relevant questions first. Supporting documents start collapsed and are loaded on demand. Changing a prerequisite drops unreachable follow-up choices and their Other text from the draft and submission.
- A summary link opened from the collapsed interview uses a standalone preview of the selected document, not the expanded reader with a primary document behind it. Keep the opener context in navigation state rather than inferring it from `document_id`: direct deep links and the expanded supporting section keep their normal viewer behavior. Closing a summary preview returns to the same collapsed interview, question, and draft, just like browser Back.
- The release ships the interview in the Cortex executable, not as a separate Recipes or browser deployment. Publishing a release does not establish that a running lab has adopted it. Upgrade and restart the serving executable and confirm its UI commit in **About cortex** before calling it deployed. Supporting retained forms does not require reissuing their requests.
