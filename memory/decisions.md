# Cortex decisions

## Adaptive5 plan alignment reviews

- Identify the interview by its form structure, not its title. Both the retained `submit` action and the newer `send` action are valid when the sole declared action and each question pair's `applies_to` agree and pass the same structural checks. Do not rewrite an issued form's action or broaden matching to ordinary feedback and unrelated settings.
- Open the interview from the thread in a modal. Closing it keeps the current question and draft. Ask's Other flow writes its confirmed text or preset reason to the issued Other text field. Changing a prerequisite drops unreachable follow-up choices and their Other text from the draft and submission.
- For an interview with `question_dependencies`, start with the attachments collapsed. Opening a file uses the shared preview and loads the selected document on demand. Store the opener context in navigation state so that closing a preview from a summary link restores the collapsed attachment section and the same interview draft. Direct document links open the attachment section and the requested preview.
- The release ships the interview in the Cortex executable, not as a separate Recipes or browser deployment. Publishing a release does not establish that a running lab has adopted it. Upgrade and restart the serving executable and confirm its UI commit in **About cortex** before calling it deployed. Supporting retained forms does not require reissuing their requests.
