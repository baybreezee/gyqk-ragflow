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

package models

import (
	"reflect"
	"testing"
)

func TestCompatibleVisionEnhancementEffortHTTP(t *testing.T) {
	withSSRFBypass(t)
	requests := make(chan map[string]any, 1)
	server := newThinkingPayloadServer(t, requests)
	defer server.Close()
	driver := NewOpenAIAPICompatibleModel(map[string]string{"default": server.URL}, URLSuffix{Chat: "chat/completions"})
	runThinkingPayloadRequest(t, driver, "gpt-6.2-sol", false, &ChatConfig{
		Vision: new(true), Thinking: new(true), Effort: new("high"),
	})
	body := <-requests
	if _, hasThinking := body["thinking"]; hasThinking || body["reasoning_effort"] != "high" {
		t.Fatalf("unexpected request: %#v", body)
	}
}

func TestCompatibleVisionEnhancementEffort(t *testing.T) {
	msgs := []Message{{Role: "user", Content: []any{
		map[string]any{"type": "image_url", "image_url": map[string]any{"url": "data:image/png;base64,AA=="}},
	}}}
	for _, tc := range []struct {
		name, model string
		effort      string
	}{
		{"parser", "gpt-6.2-sol", "high"},
		{"no reasoning", "gpt-6-sol", "none"},
		{"chat with image", "gpt-6.2-sol", ""},
		{"other model", "gpt-5.6-sol", ""},
		{"qwen", "Qwen/Qwen3.5-9B", ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			cfg := &ChatConfig{Vision: new(true), Thinking: new(false)}
			if tc.effort != "" {
				cfg.Effort = &tc.effort
			}
			got := buildCompatibleNonStreamBody(cfg, tc.model, msgs)
			want := buildRequestBody(cfg, tc.model, msgs, false)
			if tc.effort != "" {
				want["reasoning_effort"] = tc.effort
			} else {
				applyVllmCompatibleThinking(want, tc.model, cfg)
			}
			if !reflect.DeepEqual(got, want) {
				t.Fatalf("request body = %#v, want %#v", got, want)
			}
		})
	}
}
