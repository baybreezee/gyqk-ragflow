/*
 *  Copyright 2026 The InfiniFlow Authors. All Rights Reserved.
 *
 *  Licensed under the Apache License, Version 2.0 (the "License");
 *  you may not use this file except in compliance with the License.
 *  You may obtain a copy of the License at
 *
 *      http://www.apache.org/licenses/LICENSE-2.0
 *
 *  Unless required by applicable law or agreed to in writing, software
 *  distributed under the License is distributed on an "AS IS" BASIS,
 *  WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 *  See the License for the specific language governing permissions and
 *  limitations under the License.
 */

import type { IReferenceChunk } from '@/interfaces/database/chat';
import {
  buildCitationDisplayMap,
  resolveCitationChunk,
} from '@/utils/citation-utils';

export type ImageItem = {
  chunk: IReferenceChunk;
  numbers: number[];
};

export function referenceImages(
  referenceChunks:
    | IReferenceChunk[]
    | Record<string, IReferenceChunk>
    | undefined,
  messageContent: string,
) {
  // A table and its VLM note may point to the same image. Keep both
  // citation numbers on one thumbnail, without merging their text.
  const images = new Map<string, ImageItem>();
  for (const [key, position] of buildCitationDisplayMap(messageContent)) {
    const chunk = resolveCitationChunk(referenceChunks, key);
    if (!chunk?.image_id || !chunk.document_id) continue;
    const number = (typeof key === 'number' ? key : position) + 1;
    const id = JSON.stringify([chunk.document_id, chunk.image_id]);
    const item = images.get(id);
    if (item) {
      item.numbers.push(number);
    } else {
      images.set(id, { chunk, numbers: [number] });
    }
  }
  return [...images.values()].sort((a, b) => a.numbers[0] - b.numbers[0]);
}

export function pdfPage(chunk: IReferenceChunk) {
  if (!/\.pdf$/i.test(chunk.document_name) || !Array.isArray(chunk.positions))
    return;
  const pages = [
    ...new Set(
      chunk.positions.map((row) =>
        Array.isArray(row) && row.length === 5 ? row[0] : NaN,
      ),
    ),
  ].sort((a, b) => a - b);
  if (
    pages.length === 0 ||
    pages.some(
      (page, index) =>
        !Number.isSafeInteger(page) || page <= 0 || page !== pages[0] + index,
    )
  )
    return;
  return pages.length === 1
    ? pages[0]
    : pages[0] + '–' + pages[pages.length - 1];
}
