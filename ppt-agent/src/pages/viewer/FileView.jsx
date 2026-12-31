import React, { useEffect, useState } from 'react';
import { api } from '../../lib/api';
import SlideWorkspace from './SlideWorkspace';

/** 一个文件的详情（页面视图），左上角返回打开它的那一页 */
export default function FileView({ id, slideId, onBack }) {
  const [file, setFile] = useState(null);
  useEffect(() => { api.fileDetail(id).then((d) => setFile(d && d.file)); }, [id]);
  return (
    <div className="view">
      <div className="view-head"><button className="btn" onClick={onBack}>← 返回</button><div className="vh-title">{file ? file.name : ''}</div><div className="muted small">{file && file.path}</div></div>
      <div className="tab-body">{file && <SlideWorkspace files={[file]} initialFileId={file.id} initialSlideId={slideId} />}</div>
    </div>
  );
}
