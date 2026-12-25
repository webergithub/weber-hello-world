#!/usr/bin/env bash
# 下载伊斯坦布尔开放数据到缓存目录（约 1 分钟）。依赖: pip install s3fs pyarrow rasterio pillow numpy
set -euo pipefail
DIR="${1:-/root/.cache/ctmap2}"; mkdir -p "$DIR"; cd "$DIR"
ov() { python3 - "$1" "$2" <<'P'
import sys,s3fs,pyarrow.dataset as ds,pyarrow.compute as pc,pyarrow.parquet as pq
theme,typ=sys.argv[1:3]; B=(28.925,40.980,29.145,41.066); REL='2026-12-16.0'
fs=s3fs.S3FileSystem(anon=True); p=f'overturemaps-us-west-2/release/{REL}/theme={theme}/type={typ}/'
d=ds.dataset([f for f in fs.ls(p) if f.endswith('.parquet')],filesystem=fs,format='parquet')
f=(pc.field('bbox','xmin')<B[2])&(pc.field('bbox','xmax')>B[0])&(pc.field('bbox','ymin')<B[3])&(pc.field('bbox','ymax')>B[1])
t=d.to_table(filter=f); pq.write_table(t,typ+'.parquet'); print(typ,t.num_rows)
P
}
ov buildings building & ov transportation segment & ov base water & ov base land_use & ov base land & ov base infrastructure &
python3 - <<'P' &
import rasterio,numpy as np
from rasterio.merge import merge
B=(28.925,40.980,29.145,41.066)
u=[f'/vsicurl/https://copernicus-dem-30m.s3.amazonaws.com/Copernicus_DSM_COG_10_{n}_00_{e}_00_DEM/Copernicus_DSM_COG_10_{n}_00_{e}_00_DEM.tif' for n in('N41','N40') for e in('E028','E029')]
a,_=merge([rasterio.open(x) for x in u],bounds=B); np.save('dem.npy',a[0]); print('dem',a.shape)
P
python3 - <<'P' &
import rasterio,numpy as np
from rasterio.warp import reproject,Resampling
from rasterio.transform import from_bounds
B=(28.925,40.980,29.145,41.066); W,H=1850,956; o=np.zeros((3,H,W),'uint8')
with rasterio.open('/vsicurl/https://sentinel-cogs.s3.us-west-2.amazonaws.com/sentinel-s2-l2a-cogs/35/T/PF/2026/7/S2A_35TPF_20260727_1_L2A/TCI.tif') as s:
    for i in range(3): reproject(rasterio.band(s,i+1),o[i],dst_transform=from_bounds(*B,W,H),dst_crs='EPSG:4326',resampling=Resampling.cubic)
np.save('s2.npy',o); print('s2',o.shape)
P
wait
