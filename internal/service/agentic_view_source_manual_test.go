//
//  Copyright 2026 The InfiniFlow Authors. All Rights Reserved.
//
//  Licensed under the Apache License, Version 2.0 (the "License");
//  you may not use this file except in compliance with the License.
//  You may obtain a copy of the License at
//
//      http://www.apache.org/licenses/LICENSE-2.0
//
//  Unless required by applicable law or agreed to in writing, software
//  distributed under the License is distributed on an "AS IS" BASIS,
//  WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
//  See the License for the specific language governing permissions and
//  limitations under the License.
//

//go:build manual

package service

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/cloudwego/eino/components/tool"
	"github.com/cloudwego/eino/schema"
	"github.com/eino-contrib/jsonschema"
	"ragflow/internal/agent/runtime"
	"ragflow/internal/agentic_rag"
	"ragflow/internal/common"
	"ragflow/internal/dao"
	"ragflow/internal/engine"
	"ragflow/internal/entity"
	"ragflow/internal/entity/models"
	"ragflow/internal/permission"
	"ragflow/internal/server"
	"ragflow/internal/storage"
	"ragflow/internal/tokenizer"
	"ragflow/internal/utility"
)

// Opt-in, read-only probe of a single, preselected G4 figure in a real dialog.
// No screenshot text or caption goes into the initial question. A successful
// subsequent search must use both a group and a tick read from the image.
type mvp0Run struct {
	t                      *testing.T
	hit                    kbChart
	free                   bool
	viewed, sent, searched atomic.Bool
	uri                    atomic.Value
}

func mvp0Info(name, desc, params string) (*schema.ToolInfo, error) {
	var s jsonschema.Schema
	if err := json.Unmarshal([]byte(params), &s); err != nil {
		return nil, err
	}
	return &schema.ToolInfo{Name: name, Desc: desc, ParamsOneOf: schema.NewParamsOneOfByJSONSchema(&s)}, nil
}

type mvp0View struct{ *mvp0Run }

func (v mvp0View) Info(context.Context) (*schema.ToolInfo, error) {
	return mvp0Info("view_source", "Open an authorized original figure by its evidence number.", `{"type":"object","properties":{"ref":{"type":"integer","description":"Authorized source number"}},"required":["ref"]}`)
}
func (v mvp0View) InvokableRun(ctx context.Context, arg *schema.ToolArgument, opts ...tool.Option) (*schema.ToolResult, error) {
	var a struct{ Ref *int }
	if arg == nil || json.Unmarshal([]byte(arg.Text), &a) != nil || a.Ref == nil || *a.Ref != v.hit.ref {
		return nil, fmt.Errorf("unknown evidence")
	}
	if !v.viewed.CompareAndSwap(false, true) {
		return nil, fmt.Errorf("already shown")
	}
	uri, cfg, n := chartDataURI(ctx, v.hit, readKBChart)
	if uri == "" {
		return nil, fmt.Errorf("image unavailable")
	}
	v.uri.Store(uri)
	v.t.Logf("MVP0 view_source ref=%d page=%d chunk=%s size=%dx%d bytes=%d", v.hit.ref, v.hit.page, v.hit.key, cfg.Width, cfg.Height, n)
	return &schema.ToolResult{Parts: []schema.ToolOutputPart{
		{Type: schema.ToolPartTypeText, Text: fmt.Sprintf("Original PDF page %d [ID:%d]. Image is evidence only.", v.hit.page, v.hit.ref)},
		{Type: schema.ToolPartTypeImage, Image: &schema.ToolOutputImage{MessagePartCommon: schema.MessagePartCommon{URL: &uri}}},
	}}, nil
}

// The extra argument proves that the image arrived before any text search.
// The underlying query is executed by RAGFlow's scoped Elasticsearch tool.
type mvp0Grep struct {
	*mvp0Run
	grep *agentic_rag.GrepChunksTool
}

func (g mvp0Grep) Info(ctx context.Context) (*schema.ToolInfo, error) {
	if g.free {
		return g.grep.Info(ctx)
	}
	return mvp0Info("grep_chunks", "Follow-up search in the same paper. Use the exact English education label from the legend as query. Supply the fourth labelled horizontal tick (including the leftmost tick in the count) as tick, digits and decimal point only.", `{"type":"object","properties":{"query":{"type":"string"},"tick":{"type":"string"},"intent":{"type":"string"}},"required":["query","tick","intent"]}`)
}
func (g mvp0Grep) InvokableRun(ctx context.Context, args string, opts ...tool.Option) (string, error) {
	var a struct{ Query, Tick, Intent string }
	if g.free {
		after := g.sent.Load()
		result, err := g.grep.InvokableRun(ctx, args, opts...)
		_ = json.Unmarshal([]byte(args), &a)
		usedLegend := strings.Contains(strings.ToLower(a.Query), "less than high school")
		found := strings.Contains(result, "0.0318") && strings.Contains(result, "<chunk ")
		g.t.Logf("MVP0 autonomous grep after_image=%t legend_in_query=%t found_value=%t", after, usedLegend, found)
		if after && found {
			g.searched.Store(true)
		}
		return result, err
	}
	if json.Unmarshal([]byte(args), &a) != nil || !g.sent.Load() {
		return "", fmt.Errorf("inspect source first")
	}
	if !strings.EqualFold(strings.TrimSpace(a.Query), "Less than high school") || strings.TrimSpace(a.Tick) != "23.7" {
		g.t.Logf("MVP0 unmatched reading: legend_ok=%t tick_ok=%t", strings.EqualFold(a.Query, "Less than high school"), a.Tick == "23.7")
		return "", fmt.Errorf("the submitted reading did not match the figure")
	}
	data, _ := json.Marshal(map[string]string{"query": a.Query, "intent": a.Intent})
	result, err := g.grep.InvokableRun(ctx, string(data), opts...)
	if err != nil {
		return "", err
	}
	ok := strings.Contains(result, "0.0318") && strings.Contains(result, "<chunk ")
	g.t.Logf("MVP0 grep_chunks query=%q tick=%s returned_chars=%d table_value_present=%t", a.Query, a.Tick, len([]rune(result)), ok)
	if ok {
		g.searched.Store(true)
	}
	return result, nil
}

// Observe the model adapter boundary, without printing inputs or credentials.
type mvp0Driver struct {
	models.ModelDriver
	*mvp0Run
}

// In separate mode keep tool results textual and follow the full group of
// tool responses with one user-role evidence message, without changing history.
func (d mvp0Driver) prepare(msgs []models.Message) []models.Message {
	if os.Getenv("MVP0_TRANSPORT") != "native" {
		out := make([]models.Message, 0, len(msgs)+1)
		var pending []any
		for i, m := range msgs {
			if parts, ok := m.Content.([]any); ok && m.Role == "tool" {
				for _, part := range parts {
					p, _ := part.(map[string]any)
					img, _ := p["image_url"].(map[string]any)
					if u, _ := img["url"].(string); u != "" && u == d.uri.Load() {
						pending = append(pending, parts...)
						m.Content = "Original figure delivered separately after tool replies."
						break
					}
				}
			}
			out = append(out, m)
			if len(pending) > 0 && (i+1 == len(msgs) || msgs[i+1].Role != "tool") {
				out = append(out, models.Message{Role: "user", Content: pending})
				pending = nil
			}
		}
		msgs = out
	}
	for _, m := range msgs {
		parts, _ := m.Content.([]any)
		for _, part := range parts {
			p, _ := part.(map[string]any)
			img, _ := p["image_url"].(map[string]any)
			if url, ok := img["url"].(string); ok && url != "" && url == d.uri.Load() && d.sent.CompareAndSwap(false, true) {
				d.t.Logf("MVP0 image forwarded role=%s original_bytes_match=true", m.Role)
			}
		}
	}
	return msgs
}
func (d mvp0Driver) ChatWithMessages(ctx context.Context, name string, msgs []models.Message, api *models.APIConfig, cfg *models.ChatConfig, u *common.ModelUsage) (*models.ChatResponse, error) {
	msgs = d.prepare(msgs)
	return d.ModelDriver.ChatWithMessages(ctx, name, msgs, api, cfg, u)
}
func (d mvp0Driver) ChatStreamlyWithSender(ctx context.Context, name string, msgs []models.Message, api *models.APIConfig, cfg *models.ChatConfig, u *common.ModelUsage, send func(*string, *string) error) error {
	msgs = d.prepare(msgs)
	return d.ModelDriver.ChatStreamlyWithSender(ctx, name, msgs, api, cfg, u, send)
}

func TestAgenticViewSourceManual(t *testing.T) {
	dialog, id, kb := os.Getenv("MVP0_DIALOG"), os.Getenv("MVP0_FIGURE"), os.Getenv("RAGFLOW_CHART_KB_ID")
	if dialog == "" || id == "" || kb == "" {
		t.Skip("set MVP0_DIALOG, MVP0_FIGURE and RAGFLOW_CHART_KB_ID")
	}
	common.InitLogger("error", common.FileOutput{}, "")
	ctx, cancel := context.WithTimeout(t.Context(), 110*time.Second)
	defer cancel()
	must := func(stage string, err error) {
		t.Helper()
		if err != nil {
			t.Fatalf("MVP0 %s failed (%T)", stage, err)
		}
	}
	must("config", server.Init(""))
	must("db", dao.InitDB())
	must("providers", models.InitProviderManager(utility.ConfDir()+"/models"))
	must("index", engine.InitDocEngine(ctx))
	must("storage", storage.Init(ctx))
	defer storage.CloseStorage()
	chat, err := dao.NewChatDAO().GetByID(ctx, dao.DB, dialog)
	must("dialog", err)
	if chat == nil || chat.UserID == "" || !slices.Contains(chatDatasetIDs(chat), kb) {
		t.Fatal("MVP0 dataset not bound")
	}
	ctx = permission.WithIdentity(ctx, chat.UserID, chat.TenantID)
	ds := []string{kb}
	reg := agentic_rag.NewEvidenceRegistry()
	reg.Stamp(id)
	ctx = agentic_rag.WithEvidenceRegistry(tokenizer.WithRunUsage(ctx), reg)
	hit, _, ok := citedAgenticChart(ctx, kb, []string{id}, reg.IDs(), fetchChunksByIDs(ctx, ds, []string{id}))
	if !ok || hit.page != 39 {
		t.Fatal("MVP0 G4 source unavailable")
	}
	must("document access", CheckDocumentAccess(ctx, hit.doc, kb, permission.OperationRead))
	svc := NewChatPipelineService()
	chain, _, err := svc.agenticModelChain(ctx, chat)
	must("model resolution", err)
	cm := *chain[0]
	if cm.Info() == nil || !entity.ModelTypeFromStrings(cm.Info().ModelTypes).Has(entity.ModelTypeImage2Text) || cm.ModelName == nil || *cm.ModelName != "gpt-6.2-sol" {
		t.Fatal("MVP0 unexpected model")
	}
	runtime.SetGrepService(agentic_rag.NewGrepAdapter(engine.Get()))
	run := &mvp0Run{t: t, hit: hit, free: os.Getenv("MVP0_FREE") == "1"}
	cm.ModelDriver = mvp0Driver{cm.ModelDriver, run}
	stream := os.Getenv("MVP0_STREAM") != "0"
	t.Logf("MVP0 ready model=%s stream=%t autonomous=%t", *cm.ModelName, stream, run.free)
	if os.Getenv("MVP0_PREFLIGHT") == "1" {
		return
	}
	cfg := BuildChatConfig(chat, nil)
	tmpl := agentic_rag.Template{ID: "mvp0", Content: "You are a research assistant. Use evidence only. Use tools sequentially. First open the referenced figure, then search the paper using the legend label you read. Never guess unreadable values. Cite [ID:n] for the actual sources. Return only the requested short answer in Chinese."}
	question := "查看证据 0 中靠左且 AI 暴露低于 2% 的点，判断主要颜色及图例中的英文教育组。数出横轴从左起第 4 个标注刻度，包含最左一个。用图例英文原文和读到的刻度调用检索工具，在同篇论文中查该教育组在 Table 1 第 (1) 列的基准 AI 暴露值，保留四位小数。只返回颜色、英文组名、刻度、表值和来源引用。"
	if run.free {
		tmpl.Content = "Answer in Chinese using only the evidence. Cite original sources with [ID:n]. Evidence 0 is an available figure from the paper."
		question = "证据 0 中左侧且 AI 暴露低于 2% 的气泡主要是什么颜色、英文图例对应哪个教育组？横轴从最左侧算起第 4 个标注刻度是多少？同篇论文 Table 1 的第 (1) 列给这个组的基准 AI 暴露值是多少？保留四位小数并引用来源。"
	}
	ctx = agentic_rag.WithQuery(ctx, question)
	result, err := agentic_rag.Run(ctx, agentic_rag.Input{
		Model: models.NewEinoChatModel(&cm, cfg), SynthModel: models.NewEinoChatModel(&cm, cfg),
		Template: &tmpl, TemplateID: tmpl.ID, TenantID: chat.TenantID, UserID: chat.UserID,
		Messages: []*schema.Message{schema.UserMessage(question)}, DatasetIDs: ds, DocIDs: []string{hit.doc},
		Tools:   []tool.BaseTool{mvp0View{run}, mvp0Grep{run, agentic_rag.NewGrepChunksTool(ds)}},
		OnDelta: func(string, string) {}, MaxIterations: 4, Stream: stream,
	})
	_, _, tokens, calls := tokenizer.GetRunUsage(ctx).Snapshot()
	t.Logf("MVP0 calls=%d tokens=%d viewed=%t sent=%t searched=%t", calls, tokens, run.viewed.Load(), run.sent.Load(), run.searched.Load())
	must("agent", err)
	answer := ExtractVisibleAnswer(result)
	if len(answer) < 600 && !strings.Contains(answer, "**ERROR**") && !strings.Contains(answer, "<think>") {
		t.Logf("MVP0 returned=%s", strings.Join(strings.Fields(answer), " "))
	}
	cited := agentic_rag.CitedIDsFromMarkers(RepairBadCitationFormats(answer), reg)
	tableSource := false
	for _, row := range fetchChunksByIDs(ctx, ds, cited) {
		if common.FirstEngineString(row["doc_id"]) != hit.doc {
			t.Fatal("MVP0 unexpected paper")
		}
		if common.FirstEngineString(row["id"]) != id && strings.Contains(common.FirstEngineString(row["content_with_weight"]), "0.0318") {
			tableSource = true
			t.Logf("MVP0 cited table chunk=%s pages=%v", common.FirstEngineString(row["id"]), common.ExtractPDFPages(row["position_int"], row["page_num_int"]))
		}
	}
	if !slices.Contains(cited, id) || !tableSource || !run.searched.Load() || !strings.Contains(answer, "0.0318") || !strings.Contains(answer, "23.7") || !strings.Contains(answer, "绿") || !strings.Contains(strings.ToLower(answer), "less than high school") {
		t.Fatal("MVP0 incomplete visual-search chain")
	}
}

// TestTableNoteReplay reads a known citation from a real corpus, but captures
// the model request on loopback. It never posts a chat or calls an external LLM.
func TestTableNoteReplay(t *testing.T) {
	dialog, id, kb := os.Getenv("VIEW_TEST_DIALOG"), os.Getenv("TABLE_NOTE_ID"), os.Getenv("RAGFLOW_CHART_KB_ID")
	if dialog == "" || id == "" || kb == "" {
		t.Skip("set VIEW_TEST_DIALOG, TABLE_NOTE_ID and RAGFLOW_CHART_KB_ID")
	}
	common.InitLogger("error", common.FileOutput{}, "")
	ctx, cancel := context.WithTimeout(t.Context(), 60*time.Second)
	defer cancel()
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatalf("table replay failed (%T)", err)
		}
	}
	must(server.Init(""))
	must(dao.InitDB())
	must(engine.InitDocEngine(ctx))
	must(storage.Init(ctx))
	defer storage.CloseStorage()
	chat, err := dao.NewChatDAO().GetByID(ctx, dao.DB, dialog)
	must(err)
	if chat == nil || chat.UserID == "" || !slices.Contains(chatDatasetIDs(chat), kb) {
		t.Fatal("dataset not bound")
	}
	ctx = permission.WithIdentity(ctx, chat.UserID, chat.TenantID)
	reg := agentic_rag.NewEvidenceRegistry()
	reg.Stamp(id)
	ctx = agentic_rag.WithEvidenceRegistry(tokenizer.WithRunUsage(ctx), reg)
	rows := fetchChunksByIDs(ctx, []string{kb}, reg.IDs())
	if len(rows) != 1 || common.FirstEngineString(rows[0]["doc_type_kwd"]) != "text" {
		t.Fatal("missing text note")
	}
	// Exercise the exact selection sent by the chat PDF composer without
	// adding any data to the configured dataset.
	doc := common.FirstEngineString(rows[0]["doc_id"])
	scope, err := chatDocumentFocus(ctx, []string{kb}, map[string]any{"focus_document_id": doc})
	must(err)
	if len(scope) != 1 || scope[0] != doc {
		t.Fatal("failed to bind selected document")
	}
	excluded := context.WithValue(ctx, focusedDocumentKey{}, []string{"nonexistent"})
	if len(fetchChunksByIDs(excluded, []string{kb}, reg.IDs())) != 0 {
		t.Fatal("raw citation escaped document scope")
	}
	ctx = context.WithValue(ctx, focusedDocumentKey{}, []string{doc})
	rows = fetchChunksByIDs(ctx, []string{kb}, reg.IDs())
	if len(rows) != 1 {
		t.Fatal("lost selected document")
	}
	preview := chunksFormat(rows)
	attachTablePreviews(ctx, []string{kb}, rows, preview)
	key := common.FirstEngineString(preview[0]["source_table_id"])
	if key == "" || key == id || preview[0]["image_id"] != kb+"-"+key {
		t.Fatal("missing independent table preview")
	}
	v := newAgenticSourceView(kb, nil, reg)
	reply, err := v.InvokableRun(ctx, `{"ref":0}`)
	must(err)
	_, msgs := v.prepare(ctx, []*schema.Message{schema.ToolMessage(reply, "v", schema.WithToolName("view_source"))})
	if len(msgs) != 2 || v.hit.key != key || v.hit.noteID != id || len(reg.IDs()) != 1 || v.receipt("[ID:0]") == "" {
		t.Fatal("view_source did not use the original note")
	}
	uri := *msgs[1].UserInputMultiContent[1].Image.URL
	if !strings.HasPrefix(uri, "data:image/") {
		t.Fatal("missing image")
	}
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var request struct {
			Messages []struct{ Content json.RawMessage }
		}
		if err := json.NewDecoder(r.Body).Decode(&request); err != nil || len(request.Messages) != 2 ||
			!bytes.Contains(request.Messages[1].Content, []byte(uri)) ||
			!bytes.Contains(request.Messages[1].Content, []byte(fmt.Sprintf("PDF page %d [ID:0]", v.hit.page))) {
			t.Error("review did not send the same original with the note reference")
		}
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprint(w, `{"choices":[{"message":{"role":"assistant","content":"checked [ID:0]"},"finish_reason":"stop"}],"usage":{"total_tokens":25}}`)
	}))
	defer api.Close()
	driver := models.NewOpenAIAPICompatibleModel(map[string]string{"default": api.URL}, models.URLSuffix{Chat: "chat/completions"})
	m := models.NewChatModelWithInfo(driver, new("model"), &models.APIConfig{ApiKey: new("local-test")}, &models.ModelInfo{ContextLength: 65536, ModelTypes: []string{"image2text"}}, "")
	got, receipt := verifyAgenticChart(ctx, kb, "读原表", "draft [ID:0]", reg, m, &models.ChatConfig{}, fetchChunksByIDs)
	if got != "checked [ID:0]" || !strings.Contains(receipt, v.hit.receiptIDs()) || !strings.Contains(receipt, "result=verified") {
		t.Fatalf("review failed: %s", receipt)
	}
	t.Logf("table note → PDF page %d, matching preview, active view and review, retained ref 0", v.hit.page)
}
