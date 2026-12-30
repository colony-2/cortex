# Cortex decisions

## Adaptive5 plan alignment reviews

- Identify the interview by its form structure, not its title. Both the retained `submit` action and the newer `send` action are valid when the sole declared action and each question pair's `applies_to` agree and pass the same structural checks. Do not rewrite an issued form's action or broaden matching to ordinary feedback and unrelated settings.
- Open the interview from the thread in a modal. Closing it keeps the current question and draft. Ask's Other flow writes its confirmed text or preset reason to the issued Other text field. Changing a prerequisite drops unreachable follow-up choices and their Other text from the draft and submission.
- For an interview with `question_dependencies`, show the shared attachment buttons inline, as in other thread messages, but load only the document requested in the preview. Closing the preview returns to the thread and preserves the interview draft. A direct document link opens the requested preview without first loading another file.
- The release ships the interview in the Cortex executable, not as a separate Recipes or browser deployment. Publishing a release does not establish that a running lab has adopted it. Upgrade and restart the serving executable and confirm its UI commit in **About cortex** before calling it deployed. Supporting retained forms does not require reissuing their requests.

## Speaker attribution in review threads

- In `review/v2` thread headers, use the request's `sender_cell` and fall back to the job cell for older forms without it. Use a displayed agent turn's own `sender_cell` when present and the submission receipt's actor for an accepted human reply. `recipient_cell` is the destination, not a speaker, and none of these labels changes job ownership or routing.
