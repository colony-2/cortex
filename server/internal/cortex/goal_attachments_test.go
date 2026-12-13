package cortex

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"mime/multipart"
	"net/http/httptest"
	"net/textproto"
	"os"
	"strings"
	"testing"
)

type goalPart struct {
	field, name, data string
	binary            bool
}

func TestGoalAttachmentDecode(t *testing.T) {
	valid := goalPart{field: "submission", data: `{"cell":"platform","inputs":{"prompt":"hello","type":"build"}}`}
	file := func(name, data string) goalPart {
		return goalPart{field: "files", name: name, data: data, binary: true}
	}
	tests := []struct {
		name   string
		parts  []goalPart
		status int
	}{
		{"ATT-023 binary Unicode empty", []goalPart{valid, file("雪.bin", "\x00\xff"), file("empty", ""), file("A", "a"), file("a", "b")}, 0},
		{"ATT-021 browser escaped names", []goalPart{valid, {field: "filenames", data: `["a\"b.txt","a%22b.txt"]`}, file("a%22b.txt", "quoted"), file("a%22b.txt", "percent")}, 0},
		{"ATT-039 malformed names", []goalPart{valid, {field: "filenames", data: `[`}, file("0", "x")}, 400},
		{"ATT-039 non-string names", []goalPart{valid, {field: "filenames", data: `[1]`}, file("0", "x")}, 400},
		{"ATT-042 literal legacy names", []goalPart{valid, file(`a"b.txt`, "quoted"), file("a%22b.txt", "percent")}, 0},
		{"ATT-044 ordinary spaces", []goalPart{valid, file("my brief 雪.txt", "space")}, 0},
		{"ATT-041 recovered control", []goalPart{valid, {field: "filenames", data: `["a\u0001b"]`}, file("0", "x")}, 400},
		{"ATT-024 invalid names JSON", []goalPart{valid, {field: "filenames", data: `["x"] {}`}, file("0", "x")}, 400},
		{"ATT-024 null names", []goalPart{valid, {field: "filenames", data: `null`}, file("0", "x")}, 400},
		{"ATT-024 mismatched names", []goalPart{valid, {field: "filenames", data: `[]`}, file("0", "x")}, 400},
		{"ATT-024 repeated names", []goalPart{valid, {field: "filenames", data: `["x"]`}, {field: "filenames", data: `["x"]`}, file("0", "x")}, 400},
		{"ATT-026 unsafe MIME with names", []goalPart{valid, {field: "filenames", data: `["safe"]`}, file("../x", "x")}, 400},
		{"ATT-026 unsafe recovered name", []goalPart{valid, {field: "filenames", data: `["../x"]`}, file("0", "x")}, 400},
		{"ATT-027 duplicate recovered names", []goalPart{valid, {field: "filenames", data: `["x","x"]`}, file("0", "a"), file("1", "b")}, 400},
		{"ATT-024 missing", []goalPart{file("x", "x")}, 400},
		{"ATT-024 repeated", []goalPart{valid, valid}, 400},
		{"ATT-024 unknown metadata", []goalPart{{field: "submission", data: `{"unknown":true}`}}, 400},
		{"ATT-024 trailing JSON", []goalPart{{field: "submission", data: `{} {}`}}, 400},
		{"large message metadata", []goalPart{{field: "submission", data: `{"cell":"platform","inputs":{"prompt":"` + strings.Repeat("a", 1<<20) + `"}}`}}, 0},
		{"ATT-025 unknown text", []goalPart{valid, {field: "other", data: "x"}}, 400},
		{"ATT-025 text files", []goalPart{valid, {field: "files", data: "x"}}, 400},
		{"ATT-025 binary submission", []goalPart{valid, {field: "submission", name: "x", binary: true}}, 400},
		{"ATT-025 unknown file", []goalPart{valid, {field: "other", name: "x", binary: true}}, 400},
		{"ATT-027 duplicates", []goalPart{valid, file("x", "1"), file("x", "2")}, 400},
		{"attachment above the former request cap", []goalPart{valid, file("big", strings.Repeat("a", 33<<20))}, 0},
	}
	for _, name := range []string{"../x", "/x", "a/b", `a\b`, "C:x", "=x", ".", "..", " ", ""} {
		tests = append(tests, struct {
			name   string
			parts  []goalPart
			status int
		}{"ATT-026 " + name, []goalPart{valid, file(name, "x")}, 400})
	}
	many := []goalPart{valid}
	for i := 0; i < 11; i++ {
		many = append(many, file(fmt.Sprint(i), ""))
	}
	tests = append(tests, struct {
		name   string
		parts  []goalPart
		status int
	}{"attachments above the former count cap", many, 0})
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			dir := t.TempDir()
			t.Setenv("TMPDIR", dir)
			var body bytes.Buffer
			writer := multipart.NewWriter(&body)
			for _, part := range tt.parts {
				if !part.binary {
					if err := writer.WriteField(part.field, part.data); err != nil {
						t.Fatal(err)
					}
					continue
				}
				header := textproto.MIMEHeader{}
				header.Set("Content-Disposition", fmt.Sprintf(`form-data; name=%q; filename=%q`, part.field, part.name))
				header.Set("Content-Type", "application/octet-stream")
				out, err := writer.CreatePart(header)
				if err != nil {
					t.Fatal(err)
				}
				_, _ = io.WriteString(out, part.data)
			}
			_ = writer.Close()
			req := httptest.NewRequest("POST", "/", &body)
			req.ContentLength = -1
			req.Header.Set("Content-Type", writer.FormDataContentType())
			var input submitJobRequest
			var uploads goalUploads
			defer uploads.cleanup()
			artifacts, status, err := decodeGoalSubmission(req, &input, &uploads)
			if status != tt.status || (err != nil) != (tt.status != 0) {
				t.Fatalf("status %d error %v, want %d", status, err, tt.status)
			}
			if err == nil {
				var names []string
				for _, p := range tt.parts {
					if p.binary {
						names = append(names, p.name)
					}
				}
				for _, p := range tt.parts {
					if p.field == "filenames" {
						if err := json.Unmarshal([]byte(p.data), &names); err != nil {
							t.Fatal(err)
						}
					}
				}
				if len(artifacts) != len(names) {
					t.Fatal("lost files")
				}
				for i, a := range artifacts {
					if a.Name() != names[i] {
						t.Fatal("changed name")
					}
					reader, e := a.Open()
					if e != nil {
						t.Fatal(e)
					}
					data, e := io.ReadAll(reader)
					reader.Close()
					if e != nil {
						t.Fatal(e)
					}
					fileIndex := 0
					for _, p := range tt.parts {
						if p.binary {
							if fileIndex == i && string(data) != p.data {
								t.Fatal("changed bytes")
							}
							fileIndex++
						}
					}
				}
			}
			uploads.cleanup()
			entries, _ := os.ReadDir(dir)
			if len(entries) != 0 {
				t.Fatal("temporary files leaked")
			}
		})
	}
}

func TestGoalAttachmentMediaAndMalformed(t *testing.T) {
	for _, tt := range []struct {
		media, body string
		want        int
	}{{"text/plain", "{}", 415}, {"multipart/form-data; boundary=x", "broken", 400}, {"application/json", `{"cell":"x"}`, 400}, {"application/json", `{"unknown":true}`, 400}} {
		r := httptest.NewRequest("POST", "/", strings.NewReader(tt.body))
		r.Header.Set("Content-Type", tt.media)
		var req submitJobRequest
		var uploads goalUploads
		_, status, err := decodeGoalSubmission(r, &req, &uploads)
		uploads.cleanup()
		if status != tt.want {
			t.Fatalf("%s %d %v", tt.media, status, err)
		}
		if tt.body == `{"cell":"x"}` && err != nil {
			t.Fatal(err)
		}
	}
}

func TestGoalAttachmentPartialParseCleanup(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("TMPDIR", dir)
	var body bytes.Buffer
	w := multipart.NewWriter(&body)
	_ = w.WriteField("submission", `{"cell":"platform"}`)
	part, _ := w.CreateFormFile("files", "large")
	_, _ = part.Write(bytes.Repeat([]byte("x"), 7<<20))
	_ = w.Close()
	// A transport failure after spill must clean up partially parsed disk files.
	raw := body.Bytes()
	r := httptest.NewRequest("POST", "/", bytes.NewReader(raw[:len(raw)-100]))
	r.Header.Set("Content-Type", w.FormDataContentType())
	var req submitJobRequest
	var uploads goalUploads
	_, status, err := decodeGoalSubmission(r, &req, &uploads)
	uploads.cleanup()
	if status != 400 || err == nil {
		t.Fatalf("%d %v", status, err)
	}
	entries, _ := os.ReadDir(dir)
	if len(entries) != 0 {
		t.Fatal("partial parse leaked files")
	}
}

func TestGoalAttachmentJobConfigDraftEncodings(t *testing.T) {
	for _, multipartRequest := range []bool{false, true} {
		for _, test := range []struct {
			config string
			want   int
		}{
			{`null`, 400}, {`[]`, 400}, {`{"invalid":]}`, 400},
			{`{"_c2j_hook_policy":{}}`, 400}, {`{"hook_policy.grants":[]}`, 400},
			{`{"ordinary":{"$c2j_ref":{"kind":"config","name":"other"}}}`, 400},
			{`{"git-profile-ro":"power"}`, 400}, {`{"git-profile-rw":null}`, 400},
			{`{"large":"` + strings.Repeat("x", 1<<20) + `"}`, 400},
		} {
			body := `{"cell":"platform","inputs":{"prompt":"hello"},"config":` + test.config + `}`
			var buffer bytes.Buffer
			contentType := "application/json"
			if multipartRequest {
				writer := multipart.NewWriter(&buffer)
				if err := writer.WriteField("submission", body); err != nil {
					t.Fatal(err)
				}
				part, err := writer.CreateFormFile("files", "draft.txt")
				if err != nil {
					t.Fatal(err)
				}
				_, _ = io.WriteString(part, "draft bytes")
				if err := writer.Close(); err != nil {
					t.Fatal(err)
				}
				contentType = writer.FormDataContentType()
			} else {
				buffer.WriteString(body)
			}
			request := httptest.NewRequest("POST", "/api/projects/tenant/jobs", bytes.NewReader(buffer.Bytes()))
			request.Header.Set("Content-Type", contentType)
			response := httptest.NewRecorder()
			(&Server{}).handleSubmitJob(response, request)
			if response.Code != test.want {
				t.Fatalf("multipart %t: got %d, want %d: %s", multipartRequest, response.Code, test.want, response.Body)
			}
		}
	}
}

func TestGoalAttachmentLegacyJSON(t *testing.T) {
	for _, tc := range []struct {
		name, body string
		invalid    bool
	}{
		{"valid", `{"cell":"platform","inputs":{"prompt":"hello","type":"build"}}`, false},
		{"unknown", `{"unknown":true}`, true},
		{"trailing", `{} {}`, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			r := httptest.NewRequest("POST", "/", strings.NewReader(tc.body))
			var req submitJobRequest
			var uploads goalUploads
			defer uploads.cleanup()
			artifacts, _, err := decodeGoalSubmission(r, &req, &uploads)
			if (err != nil) != tc.invalid || len(artifacts) != 0 {
				t.Fatalf("artifacts %v error %v", artifacts, err)
			}
			if !tc.invalid && (req.Cell != "platform" || req.Inputs["prompt"] != "hello") {
				t.Fatalf("metadata changed: %+v", req)
			}
		})
	}
}
