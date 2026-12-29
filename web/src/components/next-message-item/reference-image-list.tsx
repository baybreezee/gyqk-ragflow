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

import Image, { useDocumentImageUrl } from '@/components/image';
import FileIcon from '@/components/file-icon';
import PdfSheet from '@/components/pdf-drawer';
import {
  Carousel,
  CarouselContent,
  CarouselItem,
  CarouselNext,
  CarouselPrevious,
} from '@/components/ui/carousel';
import { useSetModalState } from '@/hooks/common-hooks';
import { IReferenceChunk } from '@/interfaces/database/chat';
import { type ImageItem, pdfPage, referenceImages } from './reference-images';
import { middleEllipsis } from '@/utils/common-util';
import { RotateCw, ZoomIn, ZoomOut } from 'lucide-react';
import { useMemo, type MouseEvent } from 'react';
import { PhotoProvider, PhotoView } from 'react-photo-view';
import { Button } from '../ui/button';
type IProps = {
  referenceChunks?: IReferenceChunk[] | Record<string, IReferenceChunk>;
  messageContent: string;
};

const getButtonVisibilityClass = (imageCount: number) => {
  const map: Record<number, string> = {
    1: 'hidden',
    2: '@sm:hidden',
    3: '@md:hidden',
    4: '@lg:hidden',
    5: '@lg:hidden',
  };
  return map[imageCount] || (imageCount >= 6 ? '@2xl:hidden' : '');
};

/**
 * ImagePhotoView renders an image with PhotoView preview wrapper.
 * Only wraps with PhotoView when the image URL is ready to prevent
 * PhotoView from registering an empty src which causes blank preview.
 *
 */
function ImagePhotoView({ chunk, numbers }: ImageItem) {
  const {
    image_id: id,
    document_id: documentId,
    document_name: documentName,
  } = chunk;
  const page = pdfPage(chunk);
  const src = useDocumentImageUrl(id, documentId);
  const { visible, showModal, hideModal } = useSetModalState();
  const handlePreviewClick = (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    showModal();
  };

  const card = (
    <div className="relative">
      <div className="relative">
        <Image
          id={id}
          documentId={documentId}
          className="h-40 w-full object-contain"
          label={numbers.map((n) => '[' + n + ']').join(' ')}
        />
      </div>
      <Button
        variant="secondary"
        title={documentName}
        onClick={handlePreviewClick}
        className="mt-1 w-full min-w-0 gap-1 px-2 text-xs"
      >
        <span className="shrink-0 [&>img]:h-4 [&>img]:w-4 [&>svg]:h-4 [&>svg]:w-4">
          <FileIcon id={documentId} name={documentName} width={14}></FileIcon>
        </span>
        <span className="min-w-0 flex-1 truncate">
          {middleEllipsis(documentName, 10, 6)}
        </span>
        {page && <span className="shrink-0 tabular-nums">p. {page}</span>}
      </Button>
    </div>
  );

  return (
    <div className="relative">
      {/* Keep the sheet outside PhotoView: portal events still bubble through
          the React tree, so a close click inside the sheet would open preview. */}
      {src ? <PhotoView src={src}>{card}</PhotoView> : card}
      {visible && (
        <PdfSheet
          visible={visible}
          hideModal={hideModal}
          documentId={documentId}
          chunk={chunk}
        ></PdfSheet>
      )}
    </div>
  );
}

function ImageCarousel({ images }: { images: ImageItem[] }) {
  const buttonVisibilityClass = getButtonVisibilityClass(images.length);

  return (
    <PhotoProvider
      // className="[&_.PhotoView-Slider__toolbarIcon]:hidden"
      toolbarRender={({ rotate, onRotate, scale, onScale }) => {
        return (
          <>
            <RotateCw
              className="mr-4 cursor-pointer text-text-disabled hover:text-text-primary"
              onClick={() => onRotate(rotate + 90)}
            />
            <ZoomIn
              className="mr-4 cursor-pointer text-text-disabled hover:text-text-primary"
              onClick={() => onScale(scale + 1)}
            />
            <ZoomOut
              className="cursor-pointer text-text-disabled hover:text-text-primary"
              onClick={() => onScale(scale - 1)}
            />
            {/* <X className="cursor-pointer text-text-disabled hover:text-text-primary" /> */}
          </>
        );
      }}
    >
      <Carousel
        className="w-full"
        opts={{
          align: 'start',
        }}
      >
        <CarouselContent>
          {images.map((item) => (
            <CarouselItem
              key={item.numbers[0]}
              className={
                images.length <= 2
                  ? 'basis-full @sm:basis-1/2'
                  : 'basis-full @sm:basis-1/2 @md:basis-1/3 @lg:basis-1/4 @2xl:basis-1/6'
              }
            >
              <ImagePhotoView {...item} />
            </CarouselItem>
          ))}
        </CarouselContent>
        <CarouselPrevious className={buttonVisibilityClass} />
        <CarouselNext className={buttonVisibilityClass} />
      </Carousel>
    </PhotoProvider>
  );
}

export function ReferenceImageList({
  referenceChunks,
  messageContent,
}: IProps) {
  const images = useMemo(
    () => referenceImages(referenceChunks, messageContent),
    [messageContent, referenceChunks],
  );

  const imageCount = images?.length || 0;

  if (imageCount === 0) {
    return <></>;
  }

  return (
    <section className="@container w-full">
      <ImageCarousel images={images} />
    </section>
  );
}
