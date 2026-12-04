import React, { useRef, useState } from 'react';
import type { PortfolioImage } from './model';
import './portfolio-image.css';

export type UploadImage = (file: File) => Promise<string>;

export type ImageSourceEdit = {
  uploadImage: UploadImage;
  onSourceChange: (src: string) => void;
  disabled?: boolean;
  remove?: { label: string; onClick: () => void };
};

type Props = {
  image?: PortfolioImage;
  imageClassName?: string;
  className?: string;
  label?: string;
  lazy?: boolean;
  edit?: ImageSourceEdit;
};

function imageRequestUrl(src: string) {
  const builtinPrefix = '/api/portfolio/assets/';
  if (!src.startsWith(builtinPrefix)) return src;
  const filename = src.slice(builtinPrefix.length).replace(/\./g, '%2E');
  return `/api/portfolio/assets?file=${filename}`;
}

export default function PortfolioImageView({ image, imageClassName, className, label = '画像', lazy = true, edit }: Props) {
  const picker = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState('');
  const picture = image?.src ? (
    <img className={imageClassName} src={imageRequestUrl(image.src)} alt={image.alt} loading={lazy ? 'lazy' : undefined}
      draggable={edit ? false : undefined} />
  ) : null;

  if (!edit) return picture;
  const { uploadImage, onSourceChange, disabled, remove } = edit;
  const action = image?.src ? `${label}を変更` : `${label}を選択`;

  async function attach(event: React.ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    setUploading(true);
    setError('');
    try {
      const src = await uploadImage(file);
      onSourceChange(src);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '画像を添付できませんでした。');
    } finally {
      setUploading(false);
    }
  }

  function removeFrame(event: React.MouseEvent<HTMLButtonElement>) {
    const card = event.currentTarget.closest('article');
    const frame = event.currentTarget.closest('.portfolio-image-picker')?.querySelector('.portfolio-image-picker-button');
    const options = Array.from(card?.querySelectorAll<HTMLButtonElement>('.portfolio-image-picker-button') ?? []);
    const index = options.findIndex(button => button === frame);
    const next = options[index + 1] ?? options[index - 1];
    remove?.onClick();
    if (event.detail === 0) {
      requestAnimationFrame(() => {
        const target = next ?? card?.querySelector<HTMLButtonElement>('.portfolio-add-image');
        target?.focus();
      });
    }
  }

  return (
    <div className={`portfolio-image-picker${className ? ` ${className}` : ''}`}>
      <button className="portfolio-image-picker-button" type="button" disabled={disabled || uploading}
        aria-label={image?.alt ? `${action}（${image.alt}）` : action} onClick={() => picker.current?.click()}>
        {picture ?? <span className={`portfolio-image-placeholder${imageClassName ? ` ${imageClassName}` : ''}`}>
          <span><span aria-hidden="true">＋ </span>{action}</span>
        </span>}
        {picture && <span className="portfolio-image-picker-hint" aria-hidden="true">画像を変更</span>}
      </button>
      <input ref={picker} type="file" accept="image/png,image/jpeg,image/webp,image/gif"
        hidden disabled={disabled || uploading} onChange={attach} />
      {remove && (
        <button type="button" className="portfolio-edit-button portfolio-edit-danger portfolio-remove-image"
          disabled={disabled || uploading} aria-label={remove.label} onClick={removeFrame}>
          枠を削除
        </button>
      )}
      {uploading && <p className="portfolio-image-picker-status" role="status">画像をアップロード中…</p>}
      {error && <p className="portfolio-image-picker-error" role="alert">{error}</p>}
    </div>
  );
}
