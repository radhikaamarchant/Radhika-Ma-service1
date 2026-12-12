import React, { useState, useRef } from "react";
import { createPortal } from "react-dom";
import ReactCrop, { type Crop, centerCrop, makeAspectCrop } from "react-image-crop";
import "react-image-crop/dist/ReactCrop.css";

interface Props {
  imageUrl: string;
  onClose: () => void;
  onCrop: (croppedUrl: string) => void;
}

function centerAspectCrop(
  mediaWidth: number,
  mediaHeight: number,
  aspect: number,
) {
  return centerCrop(
    makeAspectCrop(
      {
        unit: "%",
        width: 90,
      },
      aspect,
      mediaWidth,
      mediaHeight,
    ),
    mediaWidth,
    mediaHeight,
  );
}

export default function ImageCropModal({ imageUrl, onClose, onCrop }: Props) {
  const [crop, setCrop] = useState<Crop>();
  const [completedCrop, setCompletedCrop] = useState<Crop>();
  const imgRef = useRef<HTMLImageElement>(null);

  function onImageLoad(e: React.SyntheticEvent<HTMLImageElement>) {
    const { width, height } = e.currentTarget;
    setCrop(centerAspectCrop(width, height, 1));
  }

  const handleSave = async () => {
    if (!completedCrop || !imgRef.current) {
      onClose();
      return;
    }
    
    const image = imgRef.current;
    const canvas = document.createElement("canvas");
    const scaleX = image.naturalWidth / image.width;
    const scaleY = image.naturalHeight / image.height;
    
    // We want a square output since it's a profile picture
    const originalSize = Math.max(completedCrop.width * scaleX, completedCrop.height * scaleY);
    const size = Math.min(originalSize, 800); // limit to 800px to prevent huge base64 strings
    
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    
    if (!ctx) {
      onClose();
      return;
    }
    
    ctx.imageSmoothingQuality = "high";
    
    const cropX = completedCrop.x * scaleX;
    const cropY = completedCrop.y * scaleY;
    const cropWidth = completedCrop.width * scaleX;
    const cropHeight = completedCrop.height * scaleY;

    ctx.drawImage(
      image,
      cropX,
      cropY,
      cropWidth,
      cropHeight,
      0,
      0,
      size,
      size,
    );
    
    const base64Image = canvas.toDataURL("image/jpeg", 0.7);
    onCrop(base64Image);
  };

  const modalContent = (
    <div className="fixed inset-0 z-[300] bg-black md:bg-black/80 flex flex-col md:items-center md:justify-center md:p-8">
      {/* Mobile Header (Hidden on Desktop) */}
      <div className="md:hidden flex justify-between items-center p-4 bg-black text-white mobile-modal-safe w-full shrink-0">
        <button type="button" onClick={onClose} className="px-3 py-1 font-normal text-[15px]">Cancel</button>
        <span className="font-normal text-[16px]">Crop Image</span>
        <button type="button" onClick={handleSave} className="px-3 py-1 text-kite-blue font-medium text-[15px]">Done</button>
      </div>

      {/* Desktop Modal Container */}
      <div className="flex-1 md:flex-initial md:bg-white md:dark:bg-kite-surface md:rounded-lg md:overflow-hidden md:flex md:flex-col md:w-full md:max-w-2xl md:shadow-2xl flex flex-col w-full h-full md:h-auto md:max-h-[80vh]">
        {/* Desktop Header (Hidden on Mobile) */}
        <div className="hidden md:flex justify-between items-center p-4 border-b border-kite-border bg-white dark:bg-kite-surface text-kite-text shrink-0">
          <span className="font-medium text-[16px]">Crop Image</span>
          <div className="flex space-x-3">
            <button type="button" onClick={onClose} className="px-4 py-1.5 font-medium text-kite-text-light hover:bg-gray-100 dark:md:hover:bg-[#000000] rounded transition-colors text-[14px]">
              Cancel
            </button>
            <button type="button" onClick={handleSave} className="px-4 py-1.5 bg-[#4184F3] hover:bg-[#387ED1] text-white font-medium rounded transition-colors text-[14px]">
              Save
            </button>
          </div>
        </div>
        
        {/* Crop Area */}
        <div className="flex-1 flex items-center justify-center overflow-hidden bg-black md:bg-gray-900 md:dark:bg-black p-4">
          <ReactCrop
            crop={crop}
            onChange={(_, percentCrop) => setCrop(percentCrop)}
            onComplete={(c) => setCompletedCrop(c)}
            aspect={1}
            circularCrop
          >
            <img
              ref={imgRef}
              alt="Crop me"
              src={imageUrl}
              onLoad={onImageLoad}
              style={{ maxHeight: "70vh", maxWidth: "100%" }}
            />
          </ReactCrop>
        </div>
      </div>
    </div>
  );

  if (typeof document !== "undefined") {
    return createPortal(modalContent, document.body);
  }

  return modalContent;
}
