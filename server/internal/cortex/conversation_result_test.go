package cortex

import (
	"encoding/json"
	"os"
	"testing"

	"github.com/colony-2/c2j/pkg/story"
	"github.com/stretchr/testify/require"
)

func TestProjectConversationResult(t *testing.T) {
	manifest := &story.FinalDocuments{Documents: []story.FinalDocument{
		{Alias: "first.md"}, {Alias: " second.md"}, {Alias: "unlisted.md"},
	}}
	result := projectConversationResult(json.RawMessage(`{
		"summary":"legacy",
		"result":{"type":"result/v1","summary":"Answer\n\n`+"```"+`sh\necho hello\n`+"```"+`",
		"documents":[{"document_id":" second.md","title":"<plain>"},{"document_id":"first.md","description":"Exact alias"},
		{"document_id":"second.md","url":"https://example.invalid/untrusted"},{"document_id":"first.md","title":"Duplicate"}]},
		"other":"not requester-facing"
	}`), manifest)
	require.NotNil(t, result)
	require.Equal(t, "result/v1", result.Type)
	require.Equal(t, "Answer\n\n```sh\necho hello\n```", result.Summary)
	require.Equal(t, []resultDocument{
		{DocumentID: " second.md", Title: "<plain>"},
		{DocumentID: "first.md", Description: "Exact alias", Diagnostic: "Duplicate document selection ignored."},
		{DocumentID: "second.md", Diagnostic: "Document not declared in this result's artifact manifest."},
	}, result.Documents)
	encoded, err := json.Marshal(result)
	require.NoError(t, err)
	for _, excluded := range []string{"legacy", "unlisted.md", "example.invalid", "not requester-facing"} {
		require.NotContains(t, string(encoded), excluded)
	}
}

func TestProjectConversationResultFallback(t *testing.T) {
	manifest := &story.FinalDocuments{}
	for name, raw := range map[string]string{
		"unknown version":    `{"type":"result/v2","summary":"other","documents":[]}`,
		"malformed object":   `[]`,
		"missing summary":    `{"type":"result/v1","documents":[]}`,
		"blank summary":      `{"type":"result/v1","summary":" \n","documents":[]}`,
		"null documents":     `{"type":"result/v1","summary":"other","documents":null}`,
		"invalid descriptor": `{"type":"result/v1","summary":"other","documents":[{"document_id":"doc","title":null}]}`,
	} {
		t.Run(name, func(t *testing.T) {
			require.Equal(t, &conversationResult{Summary: "legacy"}, projectConversationResult(json.RawMessage(`{"summary":"legacy","result":`+raw+`}`), manifest))
		})
	}
	for _, output := range []string{`{"summary":{}}`, `{"summary":" \n"}`, `{"internal":"not a summary"}`, `null`, `[]`} {
		require.Nil(t, projectConversationResult(json.RawMessage(output), manifest))
	}
	versioned := projectConversationResult(json.RawMessage(`{"summary":"legacy","result":{"type":"result/v1","summary":"new","documents":[]}}`), manifest)
	require.Equal(t, &conversationResult{Type: "result/v1", Summary: "new", Documents: []resultDocument{}}, versioned)
	archived, err := os.ReadFile("testdata/archived-legacy-result.json")
	require.NoError(t, err)
	result := projectConversationResult(archived, manifest)
	require.Contains(t, result.Summary, "```sh\nbash scripts/install-web-deps.sh && make web-embed && bash scripts/go.sh install ./server/cmd/cortex\n```")
	require.Empty(t, result.Type)
}
