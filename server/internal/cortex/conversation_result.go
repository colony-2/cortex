package cortex

import (
	"encoding/json"
	"strings"

	"github.com/colony-2/c2j/pkg/story"
)

type resultDocument struct {
	DocumentID  string `json:"document_id"`
	Title       string `json:"title,omitempty"`
	Description string `json:"description,omitempty"`
	Diagnostic  string `json:"diagnostic,omitempty"`
}

type conversationResult struct {
	Type      string           `json:"type,omitempty"`
	Summary   string           `json:"summary"`
	Documents []resultDocument `json:"documents"`
}

func resultString(raw json.RawMessage) (string, bool) {
	var value *string
	if json.Unmarshal(raw, &value) != nil || value == nil {
		return "", false
	}
	return *value, true
}

func projectConversationResult(output json.RawMessage, manifest *story.FinalDocuments) *conversationResult {
	var fields map[string]json.RawMessage
	if json.Unmarshal(output, &fields) != nil {
		return nil
	}
	if result := projectResultV1(fields["result"], manifest); result != nil {
		return result
	}
	if summary, ok := resultString(fields["summary"]); ok && strings.TrimSpace(summary) != "" {
		return &conversationResult{Summary: summary}
	}
	return nil
}

func projectResultV1(raw json.RawMessage, manifest *story.FinalDocuments) *conversationResult {
	var fields map[string]json.RawMessage
	if json.Unmarshal(raw, &fields) != nil {
		return nil
	}
	kind, _ := resultString(fields["type"])
	summary, _ := resultString(fields["summary"])
	var descriptors []map[string]json.RawMessage
	if kind != "result/v1" || strings.TrimSpace(summary) == "" || json.Unmarshal(fields["documents"], &descriptors) != nil || descriptors == nil {
		return nil
	}
	result := &conversationResult{Type: kind, Summary: summary, Documents: make([]resultDocument, 0, len(descriptors))}
	declared := make(map[string]bool, len(manifest.Documents))
	for _, doc := range manifest.Documents {
		declared[doc.Alias] = true
	}
	seen := make(map[string]int, len(descriptors))
	duplicates := make(map[string]bool)
	for _, descriptor := range descriptors {
		alias, _ := resultString(descriptor["document_id"])
		if alias == "" {
			return nil
		}
		doc := resultDocument{DocumentID: alias}
		for _, field := range []struct {
			name   string
			target *string
		}{{"title", &doc.Title}, {"description", &doc.Description}} {
			if raw, exists := descriptor[field.name]; exists {
				value, ok := resultString(raw)
				if !ok {
					return nil
				}
				*field.target = value
			}
		}
		if position, duplicate := seen[alias]; duplicate {
			original := &result.Documents[position]
			if !duplicates[alias] {
				original.Diagnostic = strings.TrimSpace(original.Diagnostic + " Duplicate document selection ignored.")
				duplicates[alias] = true
			}
			continue
		}
		if !declared[alias] {
			doc.Diagnostic = "Document not declared in this result's artifact manifest."
		}
		seen[alias] = len(result.Documents)
		result.Documents = append(result.Documents, doc)
	}
	return result
}
