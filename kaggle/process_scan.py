#!/usr/bin/env python3
"""
Pipeline de fotogrametría para Kaggle (Lienzos Bolivia · Escáner 3D).

Flujo:
1. Prepara las imágenes y metadata.json desde el Dataset de Kaggle (descomprime .zip si existe).
2. Ejecuta COLMAP (SfM con escena completa por defecto para alinear todas las vistas + densificación PatchMatch).
3. Genera máscaras binarias con rembg sobre las imágenes rectificadas y las aplica en StereoFusion
   (recorta el fondo y el hueco central de los marcos vacíos; opcional --mask-sfm para plato giratorio).
4. Reconstruye la malla (Poisson mesher), limpia/simplifica, escala a metros y exporta .glb.
   - Si es un marco vacío (`wall_frame`) y `addCanvasPlane` es true, añade una malla
     rectangular `CanvasPlane` con UV [0, 1] x [0, 1] en las medidas internas exactas.
   - Si es producto de pared (`wall_frame`/`wall_cross`) y `closeBack` es true, añade
     un plano liviano trasero `BackPlane`.
"""

import argparse
import json
import os
import shutil
import subprocess
import sys
import zipfile
from pathlib import Path
from typing import Dict, List, Optional, Tuple

IMAGE_EXTENSIONS = {".jpg", ".jpeg", ".png", ".webp"}


def log(msg: str) -> None:
    print(f"[escaner-3d] {msg}", flush=True)


def run_cmd(cmd: List[str], env: Optional[Dict[str, str]] = None) -> None:
    log("Ejecutando: " + " ".join(cmd))
    subprocess.run(cmd, check=True, env=env)


def find_metadata_file(root: Path) -> Optional[Path]:
    for path in root.rglob("metadata.json"):
        return path
    return None


def prepare_dataset(input_dir: Path, work_dir: Path) -> Tuple[Path, Dict]:
    """Localiza o descomprime imágenes y metadata.json en work_dir/images."""
    images_dir = work_dir / "images"
    extracted_dir = work_dir / "extracted"
    images_dir.mkdir(parents=True, exist_ok=True)

    source_roots = [input_dir]
    zip_files = sorted(input_dir.rglob("*.zip"))
    if zip_files:
        extracted_dir.mkdir(parents=True, exist_ok=True)
        for zf in zip_files:
            log(f"Extrayendo archivo ZIP: {zf.name}")
            with zipfile.ZipFile(zf, "r") as archive:
                archive.extractall(extracted_dir)
        source_roots.insert(0, extracted_dir)

    metadata: Dict = {}
    for root in source_roots:
        meta_path = find_metadata_file(root)
        if meta_path:
            try:
                metadata = json.loads(meta_path.read_text(encoding="utf-8"))
                log(f"metadata.json cargado desde {meta_path}")
                break
            except Exception as exc:
                log(f"Advertencia: no se pudo leer {meta_path}: {exc}")

    # Recolecta imágenes evitando duplicados por nombre
    seen = set()
    copied = 0
    for root in source_roots:
        for file_path in sorted(root.rglob("*")):
            if not file_path.is_file():
                continue
            if file_path.suffix.lower() not in IMAGE_EXTENSIONS:
                continue
            if file_path.name in seen:
                continue
            # Ignora archivos que ya estén dentro de masks/
            if "masks" in file_path.parts:
                continue
            dest = images_dir / file_path.name
            if file_path.resolve() != dest.resolve():
                shutil.copy2(file_path, dest)
            seen.add(file_path.name)
            copied += 1

    if copied == 0:
        raise FileNotFoundError(f"No se encontraron imágenes en {input_dir}")

    log(f"Dataset preparado: {copied} imágenes en {images_dir}")
    return images_dir, metadata


def generate_masks(
    images_dir: Path,
    masks_dir: Path,
    model_name: str = "u2net",
    overwrite: bool = False,
) -> Path:
    """Genera máscaras binarias (blanco=objeto, negro=fondo) compatibles con COLMAP."""
    from PIL import Image
    import numpy as np
    from rembg import new_session, remove

    masks_dir.mkdir(parents=True, exist_ok=True)
    log(f"Cargando modelo rembg '{model_name}'...")
    session = new_session(model_name)

    image_files = sorted(
        p for p in images_dir.iterdir()
        if p.is_file() and p.suffix.lower() in IMAGE_EXTENSIONS
    )

    for idx, img_path in enumerate(image_files, start=1):
        # COLMAP espera <image_name>.png para cada imagen (ej. frente_001.jpg.png)
        mask_path = masks_dir / f"{img_path.name}.png"
        if mask_path.exists() and not overwrite:
            continue

        with Image.open(img_path) as img:
            rgba = remove(img.convert("RGBA"), session=session)
            alpha = np.array(rgba)[:, :, 3]
            binary_mask = (alpha > 127).astype(np.uint8) * 255
            if binary_mask.mean() < 255 * 0.03:
                log(
                    f"Advertencia: máscara casi vacía para {img_path.name} "
                    f"(<3% primer plano); usando máscara blanca completa."
                )
                binary_mask = np.full_like(binary_mask, 255)
            Image.fromarray(binary_mask).save(mask_path)

        if idx % 10 == 0 or idx == len(image_files):
            log(f"Máscaras generadas: {idx}/{len(image_files)}")

    return masks_dir


def load_camera_centers(colmap_dir: Optional[Path]):
    """Obtiene centros de cámara (K, 3) en coordenadas de mundo COLMAP."""
    if colmap_dir is None:
        return None
    import numpy as np

    candidates = [
        colmap_dir / "dense" / "sparse",
        colmap_dir / "sparse" / "best",
        colmap_dir / "sparse" / "0",
    ]
    for sparse_path in candidates:
        if not sparse_path.exists():
            continue
        try:
            import pycolmap

            rec = pycolmap.Reconstruction(str(sparse_path))
            centers = [
                np.asarray(img.projection_center(), dtype=np.float64)
                for img in rec.images.values()
            ]
            if centers:
                return np.vstack(centers)
        except Exception as exc:
            log(f"Aviso: no se pudieron leer cámaras desde {sparse_path}: {exc}")
    return None


def compute_min_area_rect_axes_2d(pts_2d):
    """Calcula ejes ortogonales (u, v) del rectángulo de área mínima robusto (q01..q99)."""
    import numpy as np

    pts = np.asarray(pts_2d, dtype=np.float64)
    if len(pts) < 10:
        return np.array([1.0, 0.0]), np.array([0.0, 1.0])

    # Submuestreo determinista y filtrado radial suave contra puntos aislados
    if len(pts) > 15000:
        step = max(1, len(pts) // 15000)
        sample = pts[::step][:15000]
    else:
        sample = pts

    med = np.median(sample, axis=0)
    radii = np.linalg.norm(sample - med, axis=1)
    r_cut = float(np.percentile(radii, 99.5))
    if r_cut > 1e-9:
        sample = sample[radii <= r_cut]
    if len(sample) < 10:
        sample = pts[: min(len(pts), 15000)]

    centered = sample - sample.mean(axis=0)

    def rect_area(theta: float) -> float:
        c = np.cos(theta)
        s = np.sin(theta)
        u = centered[:, 0] * c + centered[:, 1] * s
        v = -centered[:, 0] * s + centered[:, 1] * c
        u01, u99 = np.percentile(u, [1.0, 99.0])
        v01, v99 = np.percentile(v, [1.0, 99.0])
        return float((u99 - u01) * (v99 - v01))

    # Barrido grueso en [0, pi/2) cada 0.25°
    coarse_angles = np.linspace(0.0, np.pi / 2.0, 360, endpoint=False)
    best_theta = float(min(coarse_angles, key=rect_area))

    # Barrido fino ±0.5° cada 0.02°
    half_deg = np.deg2rad(0.5)
    fine_angles = np.linspace(best_theta - half_deg, best_theta + half_deg, 51)
    best_theta = float(min(fine_angles, key=rect_area))

    axis_u = np.array([np.cos(best_theta), np.sin(best_theta)], dtype=np.float64)
    axis_v = np.array([-axis_u[1], axis_u[0]], dtype=np.float64)

    u_all = centered @ axis_u
    v_all = centered @ axis_v
    span_u = float(np.percentile(u_all, 99.0) - np.percentile(u_all, 1.0))
    span_v = float(np.percentile(v_all, 99.0) - np.percentile(v_all, 1.0))
    if span_v > span_u:
        axis_u, axis_v = axis_v, -axis_u

    return axis_u, axis_v


_PLY_TYPE_MAP = {
    "char": "i1",
    "int8": "i1",
    "uchar": "u1",
    "uint8": "u1",
    "short": "<i2",
    "int16": "<i2",
    "ushort": "<u2",
    "uint16": "<u2",
    "int": "<i4",
    "int32": "<i4",
    "uint": "<u4",
    "uint32": "<u4",
    "float": "<f4",
    "float32": "<f4",
    "double": "<f8",
    "float64": "<f8",
}


def read_binary_ply_vertices(ply_path: Path):
    """Lee un PLY binary_little_endian preservando el dtype exacto de cada propiedad."""
    import numpy as np

    with ply_path.open("rb") as f:
        header_lines: List[str] = []
        raw_header = bytearray()
        is_little_endian = False
        vertex_count = 0
        in_vertex = False
        props: List[Tuple[str, str]] = []

        while True:
            line_bytes = f.readline()
            if not line_bytes:
                raise ValueError("Fin de archivo inesperado en cabecera PLY.")
            raw_header.extend(line_bytes)
            line = line_bytes.decode("ascii", errors="ignore").strip()
            header_lines.append(line)

            if line == "end_header":
                break
            if line.startswith("format "):
                is_little_endian = "binary_little_endian" in line
            elif line.startswith("element "):
                parts = line.split()
                if len(parts) == 3 and parts[1] == "vertex":
                    in_vertex = True
                    vertex_count = int(parts[2])
                else:
                    in_vertex = False
            elif line.startswith("property ") and in_vertex:
                parts = line.split()
                if len(parts) == 3 and parts[1] in _PLY_TYPE_MAP:
                    props.append((parts[2], _PLY_TYPE_MAP[parts[1]]))
                else:
                    return None, None

        if not is_little_endian or vertex_count == 0 or not props:
            return None, None

        dtype = np.dtype(props)
        verts = np.fromfile(f, dtype=dtype, count=vertex_count)
        return header_lines, verts


def write_binary_ply_vertices(ply_path: Path, header_lines: List[str], verts) -> None:
    """Escribe un PLY binary_little_endian actualizando únicamente el conteo de vértices."""
    updated_header: List[str] = []
    for line in header_lines:
        if line.startswith("element vertex "):
            updated_header.append(f"element vertex {len(verts)}")
        else:
            updated_header.append(line)
    header_bytes = ("\n".join(updated_header) + "\n").encode("ascii")
    with ply_path.open("wb") as f:
        f.write(header_bytes)
        verts.tofile(f)


def _orient_plane_normal(normal, points_center, cam_centers=None, point_normals=None):
    import numpy as np

    n = np.asarray(normal, dtype=np.float64)
    norm_len = float(np.linalg.norm(n))
    if norm_len < 1e-12:
        return np.array([0.0, 0.0, 1.0], dtype=np.float64)
    n = n / norm_len

    if cam_centers is not None and len(cam_centers) > 0:
        to_cams = np.mean(cam_centers, axis=0) - points_center
        if float(np.dot(n, to_cams)) < 0.0:
            n = -n
        return n

    if point_normals is not None and len(point_normals) > 0:
        mean_pn = np.mean(point_normals, axis=0)
        if float(np.dot(n, mean_pn)) < 0.0:
            n = -n
    return n


def _basis_from_normal(normal):
    import numpy as np

    n = normal / max(1e-12, float(np.linalg.norm(normal)))
    ref = np.array([1.0, 0.0, 0.0], dtype=np.float64)
    if abs(float(np.dot(n, ref))) > 0.9:
        ref = np.array([0.0, 1.0, 0.0], dtype=np.float64)
    b1 = np.cross(n, ref)
    b1 /= max(1e-12, float(np.linalg.norm(b1)))
    b2 = np.cross(n, b1)
    b2 /= max(1e-12, float(np.linalg.norm(b2)))
    return b1, b2


def clean_fused_point_cloud(
    fused_ply: Path,
    cleaned_ply: Path,
    colmap_dir: Path,
    product_type: str = "wall_frame",
) -> Path:
    """Filtra ruido y elimina el plano plano de la mesa/tela antes del mallado Poisson."""
    if not fused_ply.exists() or fused_ply.stat().st_size == 0:
        return fused_ply

    try:
        import numpy as np

        header_lines, verts = read_binary_ply_vertices(fused_ply)
        if header_lines is None or verts is None or len(verts) < 3000:
            log("Aviso: fused.ply no es binario estándar o tiene pocos puntos; se omite limpieza previa.")
            return fused_ply

        names = verts.dtype.names or ()
        if not all(k in names for k in ("x", "y", "z")):
            return fused_ply

        xyz = np.column_stack([verts["x"], verts["y"], verts["z"]]).astype(np.float64)
        finite_mask = np.all(np.isfinite(xyz), axis=1)
        keep_mask = finite_mask.copy()
        if int(keep_mask.sum()) < 3000:
            return fused_ply

        has_normals = all(k in names for k in ("nx", "ny", "nz"))
        pt_normals = (
            np.column_stack([verts["nx"], verts["ny"], verts["nz"]]).astype(np.float64)
            if has_normals
            else None
        )

        # 1. Filtrado estadístico de ruido flotante con Open3D (si está disponible)
        o3d = None
        try:
            import open3d as _o3d

            o3d = _o3d
            valid_idx = np.flatnonzero(keep_mask)
            pcd = o3d.geometry.PointCloud()
            pcd.points = o3d.utility.Vector3dVector(xyz[valid_idx])
            _, ind = pcd.remove_statistical_outlier(nb_neighbors=24, std_ratio=2.0)
            stat_mask = np.zeros(len(xyz), dtype=bool)
            stat_mask[valid_idx[np.asarray(ind, dtype=np.int64)]] = True
            keep_mask &= stat_mask
            log(f"Limpieza estadística fused.ply: {int(keep_mask.sum())}/{len(xyz)} puntos retenidos.")
        except Exception as exc:
            log(f"Aviso: filtro estadístico Open3D omitido ({exc}).")

        if int(keep_mask.sum()) < 3000:
            return fused_ply

        # 2. Para marcos y cruces de pared: detectar y eliminar la tela/mesa plana
        if product_type in ("wall_frame", "wall_cross"):
            cam_centers = load_camera_centers(colmap_dir)
            pts_valid = xyz[keep_mask]
            center = np.median(pts_valid, axis=0)
            p_min = np.percentile(pts_valid, 1.0, axis=0)
            p_max = np.percentile(pts_valid, 99.0, axis=0)
            diag = max(1e-6, float(np.linalg.norm(p_max - p_min)))

            plane_model = None
            inliers_count = 0
            if o3d is not None:
                try:
                    pcd_p = o3d.geometry.PointCloud()
                    pcd_p.points = o3d.utility.Vector3dVector(pts_valid)
                    plane_model, inliers = pcd_p.segment_plane(
                        distance_threshold=0.01 * diag,
                        ransac_n=3,
                        num_iterations=1000,
                    )
                    inliers_count = len(inliers)
                except Exception as exc:
                    log(f"Aviso: segment_plane falló ({exc}), usando PCA.")

            if plane_model is not None:
                a, b, c, d = [float(x) for x in plane_model]
                raw_n = np.array([a, b, c], dtype=np.float64)
            else:
                cov_pts = pts_valid - pts_valid.mean(axis=0)
                _, _, vh = np.linalg.svd(cov_pts, full_matrices=False)
                raw_n = vh[-1]
                d = -float(np.dot(raw_n, pts_valid.mean(axis=0)))

            n_front = _orient_plane_normal(
                raw_n,
                center,
                cam_centers=cam_centers,
                point_normals=(pt_normals[keep_mask] if pt_normals is not None else None),
            )
            sign_flip = 1.0 if float(np.dot(raw_n, n_front)) >= 0.0 else -1.0
            d_oriented = d * sign_flip / max(1e-12, float(np.linalg.norm(raw_n)))

            h_all = (xyz - center) @ n_front
            h_valid = h_all[keep_mask]
            h02, h98 = np.percentile(h_valid, [2.0, 98.0])
            thickness = max(1e-6, float(h98 - h02))

            b1, b2 = _basis_from_normal(n_front)
            rel_valid = pts_valid - center
            uv_valid = np.column_stack([rel_valid @ b1, rel_valid @ b2])
            axis_u2, axis_v2 = compute_min_area_rect_axes_2d(uv_valid)
            e_u = axis_u2[0] * b1 + axis_u2[1] * b2
            e_v = axis_v2[0] * b1 + axis_v2[1] * b2

            rel_all = xyz - center
            u_all = rel_all @ e_u
            v_all = rel_all @ e_v
            u_valid = u_all[keep_mask]
            v_valid = v_all[keep_mask]

            u02, u98 = np.percentile(u_valid, [2.0, 98.0])
            v02, v98 = np.percentile(v_valid, [2.0, 98.0])
            uc = 0.5 * float(u02 + u98)
            vc = 0.5 * float(v02 + v98)
            span_u = max(1e-6, float(u98 - u02))
            span_v = max(1e-6, float(v98 - v02))

            h_cut = None
            if product_type == "wall_frame":
                center_mask = (
                    keep_mask
                    & (np.abs(u_all - uc) < 0.20 * span_u)
                    & (np.abs(v_all - vc) < 0.20 * span_v)
                )
                center_count = int(center_mask.sum())
                if center_count >= 50:
                    h_center = h_all[center_mask]
                    h_mid = float(np.median(h_center))
                    if h_mid < h02 + 0.45 * thickness:
                        h_table = float(np.percentile(h_center, 80.0))
                        h_cut = h_table + 0.08 * thickness
                        log(
                            f"Plano de mesa detectado en el centro del marco "
                            f"({center_count} pts, corte h > {h_cut:.4f})."
                        )

            # Comprobar también si el plano dominante RANSAC corresponde al fondo/mesa
            inlier_ratio = inliers_count / max(1, len(pts_valid))
            h_ransac = -d_oriented - float(np.dot(n_front, center))
            if inlier_ratio > 0.18 and h_ransac < h02 + 0.25 * thickness:
                ransac_cut = h_ransac + 0.08 * thickness
                h_cut = ransac_cut if h_cut is None else max(h_cut, ransac_cut)
                log(
                    f"Plano dominante RANSAC inferior detectado "
                    f"({inlier_ratio * 100:.1f}% pts, corte h > {h_cut:.4f})."
                )

            # Quitar ruido por debajo de la base
            keep_mask &= (h_all >= h02 - 0.10 * thickness)
            if h_cut is not None:
                keep_mask &= (h_all > h_cut)

            # Para marcos vacíos, eliminar cualquier isla de tela en el hueco central
            if product_type == "wall_frame":
                inner_island_mask = (
                    (np.abs(u_all - uc) < 0.30 * span_u)
                    & (np.abs(v_all - vc) < 0.30 * span_v)
                    & (h_all < h02 + 0.55 * thickness)
                )
                removed_inner = int((keep_mask & inner_island_mask).sum())
                if removed_inner > 0:
                    keep_mask &= ~inner_island_mask
                    log(f"Se eliminaron {removed_inner} puntos residuales dentro del hueco central.")

        kept = int(keep_mask.sum())
        if kept < 2500:
            log(
                f"Advertencia: limpieza previa dejó solo {kept} puntos (<2500); "
                "se conserva fused.ply original."
            )
            return fused_ply

        write_binary_ply_vertices(cleaned_ply, header_lines, verts[keep_mask])
        log(f"Nube limpia guardada en {cleaned_ply.name}: {kept}/{len(verts)} puntos.")
        return cleaned_ply
    except Exception as exc:
        log(f"Aviso: no se pudo limpiar fused.ply ({exc}); usando original.")
        return fused_ply


def mesh_point_cloud(fused_ply: Path, meshed_ply: Path) -> Path:
    """Reconstruye una malla Poisson a partir de la nube de puntos densa fused.ply."""
    headless_env = os.environ.copy()
    headless_env.setdefault("QT_QPA_PLATFORM", "offscreen")

    # 1. Intentar pycolmap.poisson_meshing si está disponible
    try:
        import pycolmap

        if hasattr(pycolmap, "poisson_meshing"):
            log("Generando malla con pycolmap.poisson_meshing (trim=7.5)...")
            used_options = False
            if hasattr(pycolmap, "PoissonMeshingOptions"):
                try:
                    opts = pycolmap.PoissonMeshingOptions(trim=7.5)
                    pycolmap.poisson_meshing(str(fused_ply), str(meshed_ply), opts)
                    used_options = True
                except (TypeError, AttributeError):
                    pass
            if not used_options:
                pycolmap.poisson_meshing(str(fused_ply), str(meshed_ply))
            if meshed_ply.exists() and meshed_ply.stat().st_size > 0:
                return meshed_ply
    except Exception as exc:
        log(f"Aviso: pycolmap.poisson_meshing no disponible o falló ({exc}). Probando alternativa...")

    # 2. Fallback: CLI de COLMAP si está instalado
    if shutil.which("colmap"):
        try:
            log("Generando malla con CLI 'colmap poisson_mesher' (trim=7.5)...")
            run_cmd(
                [
                    "colmap", "poisson_mesher",
                    "--input_path", str(fused_ply),
                    "--output_path", str(meshed_ply),
                    "--PoissonMeshing.trim", "7.5",
                ],
                env=headless_env,
            )
            if meshed_ply.exists() and meshed_ply.stat().st_size > 0:
                return meshed_ply
        except Exception as exc:
            log(f"Aviso: 'colmap poisson_mesher' falló ({exc}). Probando Open3D...")

    # 3. Fallback: Open3D Poisson surface reconstruction
    log("Generando malla con Open3D Poisson reconstruction...")
    import numpy as np
    import open3d as o3d

    pcd = o3d.io.read_point_cloud(str(fused_ply))
    if len(pcd.points) == 0:
        raise RuntimeError(f"La nube de puntos {fused_ply} está vacía.")

    if not pcd.has_normals():
        pcd.estimate_normals(
            search_param=o3d.geometry.KDTreeSearchParamHybrid(radius=0.1, max_nn=30)
        )
        pcd.orient_normals_consistent_tangent_plane(30)

    mesh, densities = o3d.geometry.TriangleMesh.create_from_point_cloud_poisson(pcd, depth=9)
    densities_arr = np.asarray(densities)
    if len(densities_arr) > 0:
        threshold = np.quantile(densities_arr, 0.05)
        mesh.remove_vertices_by_mask(densities_arr < threshold)

    mesh.remove_degenerate_triangles()
    mesh.remove_unreferenced_vertices()
    o3d.io.write_triangle_mesh(str(meshed_ply), mesh)

    if not meshed_ply.exists() or meshed_ply.stat().st_size == 0:
        raise RuntimeError("No se pudo generar la malla Poisson con ningún backend disponible.")

    return meshed_ply


def run_colmap_pipeline(
    images_dir: Path,
    colmap_dir: Path,
    sfm_masks_dir: Optional[Path] = None,
    rembg_model: Optional[str] = "u2net",
    apply_dense_masks: bool = True,
    product_type: str = "wall_frame",
) -> Path:
    """Ejecuta reconstrucción 3D completa usando pycolmap-cuda12 (preferido) o CLI COLMAP."""
    colmap_dir.mkdir(parents=True, exist_ok=True)
    database_path = colmap_dir / "database.db"
    sparse_dir = colmap_dir / "sparse"
    dense_dir = colmap_dir / "dense"
    sparse_dir.mkdir(exist_ok=True)
    dense_dir.mkdir(exist_ok=True)

    # Limpiar base de datos previa si se re-ejecuta el pipeline
    if database_path.exists():
        database_path.unlink()

    fused_ply = dense_dir / "fused.ply"
    meshed_ply = dense_dir / "meshed_poisson.ply"

    # Ruta preferida: pycolmap-cuda12 (incluye PatchMatch Stereo con CUDA sin compilar COLMAP)
    pycolmap = None
    try:
        import pycolmap as _pycolmap

        pycolmap = _pycolmap
    except ImportError:
        pycolmap = None

    if pycolmap is not None and hasattr(pycolmap, "patch_match_stereo"):
        log(
            f"Usando pycolmap ({getattr(pycolmap, '__version__', 'sin versión')}) "
            "con soporte CUDA para reconstrucción densa."
        )
        reader_options = pycolmap.ImageReaderOptions()
        reader_options.camera_model = "SIMPLE_RADIAL"
        if sfm_masks_dir and sfm_masks_dir.exists():
            reader_options.mask_path = str(sfm_masks_dir)

        log("Extrayendo características SIFT...")
        pycolmap.extract_features(
            str(database_path),
            str(images_dir),
            camera_mode=pycolmap.CameraMode.AUTO,
            reader_options=reader_options,
        )

        log("Emparejando vistas (exhaustive matching)...")
        pycolmap.match_exhaustive(str(database_path))

        log("Ejecutando mapeo incremental (SfM)...")
        maps = pycolmap.incremental_mapping(
            str(database_path),
            str(images_dir),
            str(sparse_dir),
        )
        if not maps:
            raise RuntimeError("pycolmap no generó ninguna reconstrucción dispersa (sparse).")

        best_map = max(maps.values(), key=lambda rec: rec.num_reg_images())
        log(f"Mejor modelo disperso seleccionado: {best_map.num_reg_images()} imágenes registradas.")
        best_sparse_dir = sparse_dir / "best"
        best_sparse_dir.mkdir(parents=True, exist_ok=True)
        best_map.write(str(best_sparse_dir))

        log("Rectificando imágenes (undistort)...")
        pycolmap.undistort_images(str(dense_dir), str(best_sparse_dir), str(images_dir))

        log("Ejecutando densificación PatchMatch Stereo (CUDA)...")
        pycolmap.patch_match_stereo(str(dense_dir))

        dense_masks_dir: Optional[Path] = None
        if apply_dense_masks and rembg_model:
            log("Generando máscaras rembg sobre imágenes rectificadas para StereoFusion...")
            dense_masks_dir = generate_masks(
                dense_dir / "images",
                dense_dir / "masks",
                model_name=rembg_model,
                overwrite=True,
            )

        fusion_options = pycolmap.StereoFusionOptions()
        if dense_masks_dir and dense_masks_dir.exists():
            fusion_options.mask_path = str(dense_masks_dir)

        if fused_ply.exists():
            fused_ply.unlink()

        log("Fusionando nube de puntos densa...")
        fused_rec = pycolmap.stereo_fusion(
            str(fused_ply),
            str(dense_dir),
            options=fusion_options,
            output_type="ply",
        )
        num_fused = (
            fused_rec.num_points3D()
            if fused_rec is not None and hasattr(fused_rec, "num_points3D")
            else 0
        )
        log(f"Puntos 3D fusionados: {num_fused}")

        if dense_masks_dir and (
            not fused_ply.exists() or fused_ply.stat().st_size == 0 or num_fused < 1000
        ):
            log(
                f"Advertencia: la fusión con máscaras generó muy pocos puntos ({num_fused}). "
                "Reintentando StereoFusion sin máscaras..."
            )
            if fused_ply.exists():
                fused_ply.unlink()
            fused_rec = pycolmap.stereo_fusion(
                str(fused_ply),
                str(dense_dir),
                output_type="ply",
            )
            num_fused = (
                fused_rec.num_points3D()
                if fused_rec is not None and hasattr(fused_rec, "num_points3D")
                else 0
            )
            log(f"Puntos 3D fusionados (sin máscaras): {num_fused}")

        cleaned_ply = clean_fused_point_cloud(
            fused_ply,
            dense_dir / "fused_clean.ply",
            colmap_dir,
            product_type=product_type,
        )
        return mesh_point_cloud(cleaned_ply, meshed_ply)

    if pycolmap is not None:
        log("Aviso: pycolmap está instalado pero SIN soporte CUDA (falta patch_match_stereo). Probando CLI COLMAP...")

    if not shutil.which("colmap"):
        raise RuntimeError(
            "No se encontró pycolmap-cuda12 con CUDA ni el binario 'colmap'. "
            "En Kaggle, habilita la GPU (T4/P100) e instala: pip install pycolmap-cuda12"
        )

    headless_env = os.environ.copy()
    headless_env.setdefault("QT_QPA_PLATFORM", "offscreen")

    feat_cmd = [
        "colmap", "feature_extractor",
        "--database_path", str(database_path),
        "--image_path", str(images_dir),
        "--ImageReader.camera_model", "SIMPLE_RADIAL",
    ]
    if sfm_masks_dir and sfm_masks_dir.exists():
        feat_cmd.extend(["--ImageReader.mask_path", str(sfm_masks_dir)])
    run_cmd(feat_cmd, env=headless_env)

    run_cmd(
        [
            "colmap", "exhaustive_matcher",
            "--database_path", str(database_path),
        ],
        env=headless_env,
    )

    run_cmd(
        [
            "colmap", "mapper",
            "--database_path", str(database_path),
            "--image_path", str(images_dir),
            "--output_path", str(sparse_dir),
        ],
        env=headless_env,
    )

    model_dir = sparse_dir / "0"
    if not model_dir.exists():
        subdirs = sorted(p for p in sparse_dir.iterdir() if p.is_dir())
        if not subdirs:
            raise RuntimeError("COLMAP no generó ninguna reconstrucción dispersa (sparse).")
        model_dir = subdirs[0]

    run_cmd(
        [
            "colmap", "image_undistorter",
            "--image_path", str(images_dir),
            "--input_path", str(model_dir),
            "--output_path", str(dense_dir),
            "--output_type", "COLMAP",
        ],
        env=headless_env,
    )

    try:
        run_cmd(
            [
                "colmap", "patch_match_stereo",
                "--workspace_path", str(dense_dir),
                "--workspace_format", "COLMAP",
                "--PatchMatchStereo.geom_consistency", "true",
            ],
            env=headless_env,
        )
    except subprocess.CalledProcessError as exc:
        raise RuntimeError(
            "COLMAP CLI falló en 'patch_match_stereo' (normalmente ocurre cuando el paquete 'colmap' "
            "fue compilado sin CUDA). En Kaggle, activa la GPU e instala 'pycolmap-cuda12' "
            "con: !pip install -q pycolmap-cuda12"
        ) from exc

    dense_masks_dir = None
    if apply_dense_masks and rembg_model:
        log("Generando máscaras rembg sobre imágenes rectificadas para StereoFusion...")
        dense_masks_dir = generate_masks(
            dense_dir / "images",
            dense_dir / "masks",
            model_name=rembg_model,
            overwrite=True,
        )

    if fused_ply.exists():
        fused_ply.unlink()

    fusion_cmd = [
        "colmap", "stereo_fusion",
        "--workspace_path", str(dense_dir),
        "--workspace_format", "COLMAP",
        "--input_type", "geometric",
        "--output_type", "PLY",
        "--output_path", str(fused_ply),
    ]
    if dense_masks_dir and dense_masks_dir.exists():
        fusion_cmd.extend(["--StereoFusion.mask_path", str(dense_masks_dir)])
    run_cmd(fusion_cmd, env=headless_env)

    cleaned_ply = clean_fused_point_cloud(
        fused_ply,
        dense_dir / "fused_clean.ply",
        colmap_dir,
        product_type=product_type,
    )
    return mesh_point_cloud(cleaned_ply, meshed_ply)


def simplify_mesh(mesh, max_faces: int):
    """Reduce la cantidad de triángulos preservando forma y color."""
    if len(mesh.faces) <= max_faces:
        return mesh

    log(f"Simplificando malla: {len(mesh.faces)} -> {max_faces} caras...")
    try:
        import open3d as o3d
        import numpy as np

        o3d_mesh = o3d.geometry.TriangleMesh()
        o3d_mesh.vertices = o3d.utility.Vector3dVector(np.asarray(mesh.vertices))
        o3d_mesh.triangles = o3d.utility.Vector3iVector(np.asarray(mesh.faces))
        if hasattr(mesh.visual, "vertex_colors") and mesh.visual.vertex_colors is not None:
            colors = np.asarray(mesh.visual.vertex_colors)[:, :3] / 255.0
            o3d_mesh.vertex_colors = o3d.utility.Vector3dVector(colors)

        simplified = o3d_mesh.simplify_quadric_decimation(target_number_of_triangles=max_faces)
        simplified.remove_degenerate_triangles()
        simplified.remove_unreferenced_vertices()

        import trimesh
        vertex_colors = None
        if len(simplified.vertex_colors) == len(simplified.vertices):
            vc = (np.clip(np.asarray(simplified.vertex_colors), 0.0, 1.0) * 255).astype(np.uint8)
            alpha = np.full((vc.shape[0], 1), 255, dtype=np.uint8)
            vertex_colors = np.hstack([vc, alpha])

        return trimesh.Trimesh(
            vertices=np.asarray(simplified.vertices),
            faces=np.asarray(simplified.triangles),
            vertex_colors=vertex_colors,
            process=True,
        )
    except Exception as exc:
        log(f"Aviso: Open3D no disponible ({exc}), intentando fallback con trimesh.")
        try:
            return mesh.simplify_quadric_decimation(max_faces)
        except Exception as exc2:
            log(f"Aviso: no se pudo simplificar la malla ({exc2}), se mantiene original.")
            return mesh


def smooth_mesh_taubin(mesh, iterations: int = 4):
    """Aplica suavizado Taubin para quitar grumos sin encoger los escalones de la moldura."""
    if iterations <= 0 or len(mesh.faces) < 100:
        return mesh
    try:
        import numpy as np
        import open3d as o3d
        import trimesh

        o3d_mesh = o3d.geometry.TriangleMesh()
        o3d_mesh.vertices = o3d.utility.Vector3dVector(np.asarray(mesh.vertices, dtype=np.float64))
        o3d_mesh.triangles = o3d.utility.Vector3iVector(np.asarray(mesh.faces, dtype=np.int32))
        has_vc = (
            hasattr(mesh.visual, "vertex_colors")
            and mesh.visual.vertex_colors is not None
            and len(mesh.visual.vertex_colors) == len(mesh.vertices)
        )
        if has_vc:
            colors = np.asarray(mesh.visual.vertex_colors)[:, :3] / 255.0
            o3d_mesh.vertex_colors = o3d.utility.Vector3dVector(colors)

        smoothed = o3d_mesh.filter_smooth_taubin(number_of_iterations=iterations)
        smoothed.remove_degenerate_triangles()
        smoothed.remove_unreferenced_vertices()

        vertex_colors = None
        if len(smoothed.vertex_colors) == len(smoothed.vertices):
            vc = (np.clip(np.asarray(smoothed.vertex_colors), 0.0, 1.0) * 255).astype(np.uint8)
            alpha = np.full((vc.shape[0], 1), 255, dtype=np.uint8)
            vertex_colors = np.hstack([vc, alpha])

        log(f"Suavizado Taubin aplicado ({iterations} iteraciones).")
        return trimesh.Trimesh(
            vertices=np.asarray(smoothed.vertices),
            faces=np.asarray(smoothed.triangles),
            vertex_colors=vertex_colors,
            process=True,
        )
    except Exception as exc:
        log(f"Aviso: suavizado Taubin omitido ({exc}).")
        return mesh


def apply_transform_tracked(mesh, mat4, tracker):
    """Aplica una transformación 4x4 a la malla y acumula la matriz resultante."""
    mesh.apply_transform(mat4)
    return mat4 @ tracker


def cut_frame_inner_window(mesh, cut_hx: float, cut_hy: float):
    """Recorta la membrana interior de Poisson y alinea el borde interno al rectángulo exacto."""
    import numpy as np
    import trimesh

    verts = np.asarray(mesh.vertices, dtype=np.float64).copy()
    faces = np.asarray(mesh.faces, dtype=np.int64)
    if len(faces) == 0:
        return mesh

    inside_v = (np.abs(verts[:, 0]) < cut_hx) & (np.abs(verts[:, 1]) < cut_hy)
    centroids = verts[faces].mean(axis=1)
    inside_c = (np.abs(centroids[:, 0]) < cut_hx * 0.96) & (np.abs(centroids[:, 1]) < cut_hy * 0.96)
    all_inside = np.all(inside_v[faces], axis=1)
    drop_mask = all_inside | inside_c
    survive_mask = ~drop_mask

    survive_count = int(survive_mask.sum())
    if survive_count < 500:
        log(
            f"Aviso: recorte interior dejaría solo {survive_count} caras (<500); "
            "se omite el recorte de ventana."
        )
        return mesh

    kept_faces = faces[survive_mask]
    used_verts = np.unique(kept_faces)
    snap_idx = used_verts[inside_v[used_verts]]

    # Ajustar vértices de borde que entren ligeramente en la abertura hacia la arista más cercana
    for vi in snap_idx:
        x, y = verts[vi, 0], verts[vi, 1]
        dx = cut_hx - abs(x)
        dy = cut_hy - abs(y)
        if dx <= dy:
            verts[vi, 0] = cut_hx if x >= 0.0 else -cut_hx
        else:
            verts[vi, 1] = cut_hy if y >= 0.0 else -cut_hy

    vc = None
    if (
        hasattr(mesh.visual, "vertex_colors")
        and mesh.visual.vertex_colors is not None
        and len(mesh.visual.vertex_colors) == len(mesh.vertices)
    ):
        vc = np.asarray(mesh.visual.vertex_colors).copy()

    cleaned = trimesh.Trimesh(vertices=verts, faces=kept_faces, vertex_colors=vc, process=False)
    cleaned.remove_unreferenced_vertices()
    nondeg = cleaned.nondegenerate_faces()
    if nondeg is not None and not np.all(nondeg):
        cleaned.update_faces(nondeg)
        cleaned.remove_unreferenced_vertices()

    log(
        f"Ventana interior recortada ({cut_hx * 2:.3f}m x {cut_hy * 2:.3f}m): "
        f"{int(drop_mask.sum())} caras eliminadas, {len(snap_idx)} vértices borde alineados."
    )
    return cleaned


def _dilate_texture_rgb(tex_rgb, valid_mask, iterations: int = 6):
    """Rellena píxeles vecinos fuera del UV para evitar sangrado negro en bordes/mipmaps."""
    import numpy as np

    out = tex_rgb.copy()
    mask = valid_mask.copy()
    h, w = mask.shape
    for _ in range(iterations):
        if np.all(mask):
            break
        acc = np.zeros((h, w, 3), dtype=np.float32)
        cnt = np.zeros((h, w), dtype=np.float32)
        for dy, dx in ((-1, 0), (1, 0), (0, -1), (0, 1)):
            sy_src = slice(max(0, -dy), h - max(0, dy))
            sx_src = slice(max(0, -dx), w - max(0, dx))
            sy_dst = slice(max(0, dy), h - max(0, -dy))
            sx_dst = slice(max(0, dx), w - max(0, -dx))
            m_src = mask[sy_src, sx_src]
            acc[sy_dst, sx_dst] += out[sy_src, sx_src] * m_src[:, :, None]
            cnt[sy_dst, sx_dst] += m_src
        fill = (~mask) & (cnt > 0)
        if not np.any(fill):
            break
        out[fill] = acc[fill] / cnt[fill][:, None]
        mask[fill] = True
    return out


def bake_planar_multiview_texture(
    mesh,
    colmap_dir: Path,
    M_aligned_from_colmap,
    tex_size: int = 2048,
):
    """Proyecta una textura UV fotográfica multi-vista sobre la malla alineada."""
    import numpy as np
    import open3d as o3d
    import pycolmap
    from PIL import Image
    from trimesh.visual.material import PBRMaterial
    from trimesh.visual.texture import TextureVisuals

    dense_sparse = colmap_dir / "dense" / "sparse"
    dense_images = colmap_dir / "dense" / "images"
    if not dense_sparse.exists() or not dense_images.exists():
        log("Aviso: faltan dense/sparse o dense/images; se conservan colores por vértice.")
        return mesh

    log(f"Horneando textura UV multi-vista ({tex_size}x{tex_size})...")
    rec = pycolmap.Reconstruction(str(dense_sparse))
    if len(rec.images) == 0:
        return mesh

    bounds = mesh.bounds
    x_min, y_min, z_min = [float(v) for v in bounds[0]]
    x_max, y_max, z_max = [float(v) for v in bounds[1]]
    span_x = max(1e-6, x_max - x_min)
    span_y = max(1e-6, y_max - y_min)

    # UVs planares ortográficos sobre la malla
    verts = np.asarray(mesh.vertices, dtype=np.float64)
    u_verts = 0.01 + 0.98 * np.clip((verts[:, 0] - x_min) / span_x, 0.0, 1.0)
    v_verts = 0.01 + 0.98 * np.clip((verts[:, 1] - y_min) / span_y, 0.0, 1.0)
    uvs = np.column_stack([u_verts, v_verts]).astype(np.float64)

    # Escena de raycasting en Open3D Tensor
    o3d_t_mesh = o3d.t.geometry.TriangleMesh()
    o3d_t_mesh.vertex.positions = o3d.core.Tensor(verts.astype(np.float32))
    o3d_t_mesh.triangle.indices = o3d.core.Tensor(np.asarray(mesh.faces, dtype=np.int32))
    scene = o3d.t.geometry.RaycastingScene()
    scene.add_triangles(o3d_t_mesh)

    # Rejilla de rayos ortográficos alineada con la orientación UV (row 0 -> v=1)
    u_lin = np.linspace(0.0, 1.0, tex_size, dtype=np.float32)
    v_lin = np.linspace(1.0, 0.0, tex_size, dtype=np.float32)
    uu, vv = np.meshgrid(u_lin, v_lin)
    x_grid = x_min + ((uu - 0.01) / 0.98) * span_x
    y_grid = y_min + ((vv - 0.01) / 0.98) * span_y
    z_start = np.full_like(x_grid, z_max + 0.5, dtype=np.float32)

    origins = np.stack([x_grid, y_grid, z_start], axis=-1)
    dirs = np.zeros_like(origins, dtype=np.float32)
    dirs[:, :, 2] = -1.0
    rays = np.concatenate([origins, dirs], axis=-1)

    ans = scene.cast_rays(o3d.core.Tensor(rays))
    t_hit = ans["t_hit"].numpy()
    prim_ids = ans["primitive_ids"].numpy()
    hit_mask = np.isfinite(t_hit) & (prim_ids < len(mesh.faces))
    num_hits = int(hit_mask.sum())
    if num_hits < 1000:
        log(f"Aviso: pocos texels impactados ({num_hits}); se conservan colores por vértice.")
        return mesh

    hit_rows, hit_cols = np.nonzero(hit_mask)
    p_aligned = np.empty((num_hits, 3), dtype=np.float64)
    p_aligned[:, 0] = x_grid[hit_rows, hit_cols]
    p_aligned[:, 1] = y_grid[hit_rows, hit_cols]
    p_aligned[:, 2] = z_start[hit_rows, hit_cols] - t_hit[hit_rows, hit_cols]

    face_normals = np.asarray(mesh.face_normals, dtype=np.float64)
    n_aligned = face_normals[prim_ids[hit_rows, hit_cols]].copy()
    # Garantizar normales hacia el frente (+Z) para el horneado frontal
    flip_n = n_aligned[:, 2] < 0.0
    n_aligned[flip_n] = -n_aligned[flip_n]
    n_len = np.linalg.norm(n_aligned, axis=1, keepdims=True)
    n_aligned /= np.maximum(n_len, 1e-12)

    M_colmap_from_aligned = np.linalg.inv(M_aligned_from_colmap)
    p_colmap = (p_aligned @ M_colmap_from_aligned[:3, :3].T) + M_colmap_from_aligned[:3, 3]

    # Seleccionar hasta 18 vistas bien distribuidas mirando desde el hemisferio frontal (+Z)
    scored_images = []
    mesh_center_aligned = np.array(
        [0.5 * (x_min + x_max), 0.5 * (y_min + y_max), 0.5 * (z_min + z_max)],
        dtype=np.float64,
    )
    for img in rec.images.values():
        img_path = dense_images / img.name
        if not img_path.exists():
            continue
        cam_c_world = np.asarray(img.projection_center(), dtype=np.float64)
        cam_c_aligned = (M_aligned_from_colmap[:3, :3] @ cam_c_world) + M_aligned_from_colmap[:3, 3]
        vec = cam_c_aligned - mesh_center_aligned
        dist = float(np.linalg.norm(vec))
        if dist < 1e-6:
            continue
        dir_vec = vec / dist
        if dir_vec[2] < 0.25:
            continue
        # Preferir vistas frontales y de 45° bien elevadas
        az = float(np.arctan2(dir_vec[1], dir_vec[0]))
        score = float(dir_vec[2])
        scored_images.append((score, az, img, cam_c_aligned, img_path))

    if not scored_images:
        log("Aviso: no se encontraron cámaras frontales para hornear textura.")
        return mesh

    # Selección diversa por sectores angulares + mejores puntuaciones
    scored_images.sort(key=lambda item: item[0], reverse=True)
    selected = []
    used_names = set()
    # Primero las 4 más frontales
    for item in scored_images[:4]:
        selected.append(item)
        used_names.add(item[2].name)
    # Luego repartir el resto en 14 sectores de azimut
    num_sectors = 14
    for s_idx in range(num_sectors):
        lo = -np.pi + (2.0 * np.pi * s_idx) / num_sectors
        hi = -np.pi + (2.0 * np.pi * (s_idx + 1)) / num_sectors
        for item in scored_images:
            if item[2].name in used_names:
                continue
            if lo <= item[1] < hi:
                selected.append(item)
                used_names.add(item[2].name)
                break
        if len(selected) >= 18:
            break
    if len(selected) < 18:
        for item in scored_images:
            if item[2].name not in used_names:
                selected.append(item)
                used_names.add(item[2].name)
            if len(selected) >= 18:
                break

    log(f"Proyectando color desde {len(selected)} vistas óptimas...")
    acc_rgb = np.zeros((num_hits, 3), dtype=np.float32)
    acc_w = np.zeros(num_hits, dtype=np.float32)
    chunk_size = 250000

    for _, _, img, cam_c_aligned, img_path in selected:
        cam = rec.cameras[img.camera_id]
        K = np.asarray(cam.calibration_matrix(), dtype=np.float64)
        pose = img.cam_from_world()

        with Image.open(img_path) as im:
            im_rgb = np.asarray(im.convert("RGB"), dtype=np.float32)
        ih, iw = im_rgb.shape[:2]

        for start in range(0, num_hits, chunk_size):
            end = min(num_hits, start + chunk_size)
            pc_sub = p_colmap[start:end]
            pa_sub = p_aligned[start:end]
            na_sub = n_aligned[start:end]

            p_cam = np.asarray(pose * pc_sub, dtype=np.float64)
            z_cam = p_cam[:, 2]
            in_front = z_cam > 1e-3
            if not np.any(in_front):
                continue

            idx_local = np.flatnonzero(in_front)
            p_cam_f = p_cam[idx_local]
            px = (K[0, 0] * (p_cam_f[:, 0] / p_cam_f[:, 2])) + K[0, 2]
            py = (K[1, 1] * (p_cam_f[:, 1] / p_cam_f[:, 2])) + K[1, 2]
            in_img = (px >= 2.0) & (px <= iw - 3.0) & (py >= 2.0) & (py <= ih - 3.0)
            if not np.any(in_img):
                continue

            idx_local = idx_local[in_img]
            px = px[in_img]
            py = py[in_img]

            # Ángulo entre normal de la superficie y vector hacia la cámara
            to_cam = cam_c_aligned[None, :] - pa_sub[idx_local]
            dists = np.linalg.norm(to_cam, axis=1)
            valid_dist = dists > 1e-4
            if not np.any(valid_dist):
                continue
            idx_local = idx_local[valid_dist]
            px = px[valid_dist]
            py = py[valid_dist]
            to_cam = to_cam[valid_dist]
            dists = dists[valid_dist]
            dir_to_cam = to_cam / dists[:, None]

            cos_ang = np.sum(na_sub[idx_local] * dir_to_cam, axis=1)
            facing = cos_ang > 0.15
            if not np.any(facing):
                continue

            idx_local = idx_local[facing]
            px = px[facing]
            py = py[facing]
            dir_to_cam = dir_to_cam[facing]
            dists = dists[facing]
            cos_ang = cos_ang[facing]

            # Prueba de visibilidad (rayo de sombra hacia la cámara)
            shadow_orig = (pa_sub[idx_local] + 1.5e-3 * na_sub[idx_local]).astype(np.float32)
            shadow_rays = np.concatenate([shadow_orig, dir_to_cam.astype(np.float32)], axis=1)
            s_ans = scene.cast_rays(o3d.core.Tensor(shadow_rays))
            s_hit = s_ans["t_hit"].numpy()
            visible = (~np.isfinite(s_hit)) | (s_hit > (dists - 3e-3))
            if not np.any(visible):
                continue

            idx_local = idx_local[visible]
            px = px[visible]
            py = py[visible]
            cos_ang = cos_ang[visible]

            # Peso por incidencia y ligera atenuación en bordes de imagen (vignette)
            nx_img = (px / max(1.0, iw - 1.0)) * 2.0 - 1.0
            ny_img = (py / max(1.0, ih - 1.0)) * 2.0 - 1.0
            vig = np.clip(1.0 - 0.35 * (nx_img * nx_img + ny_img * ny_img), 0.25, 1.0)
            w = ((cos_ang ** 3) * vig).astype(np.float32)

            # Muestreo bilineal RGB
            x0 = np.floor(px).astype(np.int32)
            y0 = np.floor(py).astype(np.int32)
            fx = (px - x0).astype(np.float32)[:, None]
            fy = (py - y0).astype(np.float32)[:, None]

            c00 = im_rgb[y0, x0]
            c10 = im_rgb[y0, x0 + 1]
            c01 = im_rgb[y0 + 1, x0]
            c11 = im_rgb[y0 + 1, x0 + 1]
            rgb = (
                c00 * (1.0 - fx) * (1.0 - fy)
                + c10 * fx * (1.0 - fy)
                + c01 * (1.0 - fx) * fy
                + c11 * fx * fy
            )

            global_idx = start + idx_local
            acc_rgb[global_idx] += rgb * w[:, None]
            acc_w[global_idx] += w

    # Rellenar texels sin cobertura con color promedio de vértices o madera cálida
    fallback_rgb = np.array([120.0, 88.0, 58.0], dtype=np.float32)
    if (
        hasattr(mesh.visual, "vertex_colors")
        and mesh.visual.vertex_colors is not None
        and len(mesh.visual.vertex_colors) > 0
    ):
        vc_arr = np.asarray(mesh.visual.vertex_colors)[:, :3].astype(np.float32)
        if len(vc_arr) > 0:
            fallback_rgb = np.median(vc_arr, axis=0)

    tex_rgb = np.broadcast_to(fallback_rgb, (tex_size, tex_size, 3)).copy()
    valid_mask = np.zeros((tex_size, tex_size), dtype=bool)

    covered = acc_w > 1e-6
    cov_rows = hit_rows[covered]
    cov_cols = hit_cols[covered]
    tex_rgb[cov_rows, cov_cols] = np.clip(acc_rgb[covered] / acc_w[covered][:, None], 0.0, 255.0)
    valid_mask[cov_rows, cov_cols] = True

    coverage_pct = 100.0 * float(covered.sum()) / max(1, num_hits)
    log(f"Cobertura de textura fotográfica: {coverage_pct:.1f}% ({int(covered.sum())}/{num_hits} texels).")

    tex_rgb = _dilate_texture_rgb(tex_rgb, valid_mask, iterations=6)
    tex_uint8 = np.clip(np.round(tex_rgb), 0, 255).astype(np.uint8)
    tex_img = Image.fromarray(tex_uint8)

    material = PBRMaterial(
        name="ProductMesh_Material",
        baseColorTexture=tex_img,
        roughnessFactor=0.72,
        metallicFactor=0.0,
    )
    mesh.visual = TextureVisuals(uv=uvs, image=tex_img, material=material)
    return mesh


def create_uv_plane(
    width_m: float,
    height_m: float,
    z_offset: float,
    name: str,
    rgba: Tuple[int, int, int, int],
    flip_normal: bool = False,
    double_sided: bool = False,
):
    """Crea un plano rectangular vertical centrado en (0, 0, z_offset) con UV [0, 1] x [0, 1]."""
    import numpy as np
    import trimesh
    from trimesh.visual.material import PBRMaterial
    from trimesh.visual.texture import TextureVisuals
    from PIL import Image

    hw = width_m / 2.0
    hh = height_m / 2.0

    vertices = np.array([
        [-hw, -hh, z_offset],
        [ hw, -hh, z_offset],
        [ hw,  hh, z_offset],
        [-hw,  hh, z_offset],
    ], dtype=np.float64)

    if flip_normal:
        faces = np.array([
            [0, 2, 1],
            [0, 3, 2],
        ], dtype=np.int64)
    else:
        faces = np.array([
            [0, 1, 2],
            [0, 2, 3],
        ], dtype=np.int64)

    uvs = np.array([
        [0.0, 0.0],
        [1.0, 0.0],
        [1.0, 1.0],
        [0.0, 1.0],
    ], dtype=np.float64)

    tex_img = Image.new("RGBA", (64, 64), rgba)
    material = PBRMaterial(
        name=f"{name}_Material",
        baseColorTexture=tex_img,
        roughnessFactor=0.85,
        metallicFactor=0.0,
        doubleSided=double_sided,
    )
    visual = TextureVisuals(uv=uvs, image=tex_img, material=material)

    plane = trimesh.Trimesh(vertices=vertices, faces=faces, visual=visual, process=False)
    plane.metadata["name"] = name
    return plane


def postprocess_and_export_glb(
    mesh_path: Path,
    metadata: Dict,
    output_glb_path: Path,
    max_faces: int = 40000,
    colmap_dir: Optional[Path] = None,
) -> Dict:
    """Nivela, limpia, recorta ventana interna, hornea textura UV, escala a metros y exporta .glb."""
    import numpy as np
    import trimesh

    log(f"Cargando malla: {mesh_path}")
    loaded = trimesh.load(mesh_path, force="mesh")
    if isinstance(loaded, trimesh.Scene):
        mesh = trimesh.util.concatenate(tuple(loaded.geometry.values()))
    else:
        mesh = loaded

    if len(mesh.faces) == 0:
        raise ValueError("La malla cargada no contiene caras.")

    # Conservar componentes conectados significativos (>=5% del mayor) para eliminar motas sin partir el marco
    components = mesh.split(only_watertight=False)
    if len(components) > 1:
        largest_len = max(len(c.faces) for c in components)
        min_keep = max(250, int(0.05 * largest_len))
        kept = [c for c in components if len(c.faces) >= min_keep]
        if not kept:
            kept = [max(components, key=lambda c: len(c.faces))]
        mesh = kept[0] if len(kept) == 1 else trimesh.util.concatenate(kept)
        log(
            f"Componentes conservados: {len(kept)}/{len(components)} "
            f"({len(mesh.faces)} caras totales, umbral >= {min_keep})."
        )

    # Suavizado Taubin antes de decimar para eliminar grumos de Poisson sin perder escalones
    mesh = smooth_mesh_taubin(mesh, iterations=4)
    mesh = simplify_mesh(mesh, max_faces=max_faces)

    product_type = metadata.get("productType", "wall_frame")
    inner_w_cm = metadata.get("innerWidthCm")
    inner_h_cm = metadata.get("innerHeightCm")
    M_aligned_from_colmap = np.eye(4, dtype=np.float64)

    # Alineación automática 3D al plano XY mirando a +Z para productos de pared
    if product_type in ("wall_frame", "wall_cross"):
        cam_centers = load_camera_centers(colmap_dir)
        verts = np.asarray(mesh.vertices, dtype=np.float64)
        v_mean = verts.mean(axis=0)
        centered = verts - v_mean
        _, _, vh = np.linalg.svd(centered, full_matrices=False)
        e_z = vh[-1]

        # Refinar normal descartando el 2% extremo de residuos para evitar inclinación por protuberancias
        proj_z = centered @ e_z
        z_lo, z_hi = np.percentile(proj_z, [2.0, 98.0])
        inlier_v = centered[(proj_z >= z_lo) & (proj_z <= z_hi)]
        if len(inlier_v) >= 50:
            _, _, vh2 = np.linalg.svd(inlier_v - inlier_v.mean(axis=0), full_matrices=False)
            e_z = vh2[-1]

        face_normals = (
            np.asarray(mesh.face_normals, dtype=np.float64)
            if len(mesh.face_normals) > 0
            else None
        )
        e_z = _orient_plane_normal(e_z, v_mean, cam_centers=cam_centers, point_normals=face_normals)

        b1, b2 = _basis_from_normal(e_z)
        uv_pts = np.column_stack([centered @ b1, centered @ b2])
        axis_u2, axis_v2 = compute_min_area_rect_axes_2d(uv_pts)
        e_x = axis_u2[0] * b1 + axis_u2[1] * b2
        e_y = axis_v2[0] * b1 + axis_v2[1] * b2
        e_x /= max(1e-12, float(np.linalg.norm(e_x)))
        e_y /= max(1e-12, float(np.linalg.norm(e_y)))

        if float(np.linalg.det(np.vstack([e_x, e_y, e_z]))) < 0.0:
            e_x = -e_x

        rot = np.vstack([e_x, e_y, e_z])
        t_rot = np.eye(4, dtype=np.float64)
        t_rot[:3, :3] = rot
        t_rot[:3, 3] = -(rot @ v_mean)
        M_aligned_from_colmap = apply_transform_tracked(mesh, t_rot, M_aligned_from_colmap)

        # Hacer coincidir orientación horizontal/vertical con (innerWidthCm, innerHeightCm)
        v_rot = np.asarray(mesh.vertices, dtype=np.float64)
        span_x = float(np.percentile(v_rot[:, 0], 99.0) - np.percentile(v_rot[:, 0], 1.0))
        span_y = float(np.percentile(v_rot[:, 1], 99.0) - np.percentile(v_rot[:, 1], 1.0))
        if inner_w_cm and inner_h_cm and abs(float(inner_w_cm) - float(inner_h_cm)) > 1e-3:
            want_landscape = float(inner_w_cm) > float(inner_h_cm)
            is_landscape = span_x > span_y
            if is_landscape != want_landscape:
                rot_90 = np.array([
                    [0.0, -1.0, 0.0, 0.0],
                    [1.0,  0.0, 0.0, 0.0],
                    [0.0,  0.0, 1.0, 0.0],
                    [0.0,  0.0, 0.0, 1.0],
                ], dtype=np.float64)
                M_aligned_from_colmap = apply_transform_tracked(mesh, rot_90, M_aligned_from_colmap)
                log("Malla rotada 90° en Z para coincidir con el ancho/alto indicado.")

        # Re-centrar usando cotas robustas [q01, q99] en XY y [q02, q99.5] en Z
        v_al = np.asarray(mesh.vertices, dtype=np.float64)
        x01, x99 = np.percentile(v_al[:, 0], [1.0, 99.0])
        y01, y99 = np.percentile(v_al[:, 1], [1.0, 99.0])
        z02, z995 = np.percentile(v_al[:, 2], [2.0, 99.5])
        center_shift = np.array(
            [0.5 * (x01 + x99), 0.5 * (y01 + y99), 0.5 * (z02 + z995)],
            dtype=np.float64,
        )
        t_center = np.eye(4, dtype=np.float64)
        t_center[:3, 3] = -center_shift
        M_aligned_from_colmap = apply_transform_tracked(mesh, t_center, M_aligned_from_colmap)

        # Aplanar cualquier protuberancia inferior debajo de z_q02
        v_flat = np.asarray(mesh.vertices, dtype=np.float64).copy()
        z_floor = float(np.percentile(v_flat[:, 2], 2.0))
        below = v_flat[:, 2] < z_floor
        if np.any(below):
            v_flat[below, 2] = z_floor
            mesh.vertices = v_flat
            log(f"Base nivelada en Z={z_floor:.4f} ({int(below.sum())} vértices ajustados).")

        log("Malla nivelada automáticamente al plano XY con frente hacia +Z.")
    else:
        centroid = mesh.bounds.mean(axis=0)
        t_center = np.eye(4, dtype=np.float64)
        t_center[:3, 3] = -centroid
        M_aligned_from_colmap = apply_transform_tracked(mesh, t_center, M_aligned_from_colmap)

    # Escalar a metros usando dimensiones físicas reales
    inner_w_m = float(inner_w_cm) / 100.0 if inner_w_cm else None
    inner_h_m = float(inner_h_cm) / 100.0 if inner_h_cm else None
    if inner_w_m and inner_h_m:
        v_sc = np.asarray(mesh.vertices, dtype=np.float64)
        raw_w = float(np.percentile(v_sc[:, 0], 99.5) - np.percentile(v_sc[:, 0], 0.5))
        raw_h = float(np.percentile(v_sc[:, 1], 99.5) - np.percentile(v_sc[:, 1], 0.5))
        raw_major = max(raw_w, raw_h)
        raw_minor = min(raw_w, raw_h)
        max_in = max(inner_w_m, inner_h_m)
        min_in = min(inner_w_m, inner_h_m)

        if raw_major > 1e-6:
            if abs(max_in - min_in) > 0.02 and raw_minor > 1e-6:
                ratio = raw_major / raw_minor
                if abs(ratio - 1.0) > 1e-3:
                    b_est = (max_in - ratio * min_in) / (2.0 * (ratio - 1.0))
                else:
                    b_est = 0.09 * max_in
                b_est = float(np.clip(b_est, 0.04 * max_in, 0.22 * max_in))
            else:
                b_est = 0.09 * max_in

            scale_factor = (max_in + 2.0 * b_est) / raw_major
            t_scale = np.diag([scale_factor, scale_factor, scale_factor, 1.0])
            M_aligned_from_colmap = apply_transform_tracked(mesh, t_scale, M_aligned_from_colmap)
            log(
                f"Malla escalada con factor {scale_factor:.4f} "
                f"(referencia interna {inner_w_cm}x{inner_h_cm} cm, moldura est. {b_est * 100:.1f} cm)."
            )

    bounds = mesh.bounds
    size_x = float(bounds[1][0] - bounds[0][0])
    size_y = float(bounds[1][1] - bounds[0][1])

    # Recortar la membrana interior de Poisson en marcos vacíos
    if product_type == "wall_frame":
        if inner_w_m and inner_h_m:
            cut_hx = inner_w_m * 0.485
            cut_hy = inner_h_m * 0.485
        else:
            cut_hx = size_x * 0.36
            cut_hy = size_y * 0.36
        mesh = cut_frame_inner_window(mesh, cut_hx, cut_hy)

    # Hornear textura UV fotográfica multi-vista para productos de pared
    baked_texture = False
    if product_type in ("wall_frame", "wall_cross") and colmap_dir is not None:
        try:
            mesh = bake_planar_multiview_texture(
                mesh,
                colmap_dir=colmap_dir,
                M_aligned_from_colmap=M_aligned_from_colmap,
                tex_size=2048,
            )
            baked_texture = isinstance(getattr(mesh, "visual", None), type(mesh.visual)) and hasattr(
                mesh.visual, "uv"
            ) and mesh.visual.uv is not None
        except Exception as exc:
            log(f"Aviso: no se pudo hornear textura UV multi-vista ({exc}); se mantienen colores por vértice.")

    scene = trimesh.Scene()
    scene.add_geometry(mesh, node_name="ProductMesh", geom_name="ProductMesh")

    bounds = mesh.bounds
    z_min, z_max = float(bounds[0][2]), float(bounds[1][2])
    size_x = float(bounds[1][0] - bounds[0][0])
    size_y = float(bounds[1][1] - bounds[0][1])
    thickness_m = z_max - z_min

    # Plano central para marcos vacíos (CanvasPlane)
    if product_type == "wall_frame" and metadata.get("addCanvasPlane", True):
        if inner_w_m and inner_h_m:
            cw = inner_w_m
            ch = inner_h_m
        else:
            cw = size_x * 0.78
            ch = size_y * 0.78
        z_canvas = z_min + thickness_m * 0.35
        canvas_plane = create_uv_plane(
            width_m=cw,
            height_m=ch,
            z_offset=z_canvas,
            name="CanvasPlane",
            rgba=(245, 245, 240, 255),
            flip_normal=False,
            double_sided=True,
        )
        scene.add_geometry(canvas_plane, node_name="CanvasPlane", geom_name="CanvasPlane")
        log(f"Plano 'CanvasPlane' añadido ({cw:.3f}m x {ch:.3f}m, z={z_canvas:.3f}m).")

    # Plano trasero liviano para productos de pared
    if product_type in ("wall_frame", "wall_cross") and metadata.get("closeBack", True):
        back_plane = create_uv_plane(
            width_m=size_x * 0.98,
            height_m=size_y * 0.98,
            z_offset=z_min,
            name="BackPlane",
            rgba=(60, 52, 46, 255),
            flip_normal=True,
            double_sided=True,
        )
        scene.add_geometry(back_plane, node_name="BackPlane", geom_name="BackPlane")
        log(f"Plano trasero 'BackPlane' añadido (z={z_min:.3f}m, normal=-Z).")

    output_glb_path.parent.mkdir(parents=True, exist_ok=True)
    scene.export(str(output_glb_path), file_type="glb")

    glb_size_mb = output_glb_path.stat().st_size / (1024 * 1024)
    stats = {
        "output_glb": str(output_glb_path),
        "vertices": int(len(mesh.vertices)),
        "faces": int(len(mesh.faces)),
        "size_mb": round(glb_size_mb, 2),
        "dimensions_m": {
            "width_x": round(size_x, 4),
            "height_y": round(size_y, 4),
            "depth_z": round(thickness_m, 4),
        },
        "baked_texture": bool(baked_texture),
        "nodes": list(scene.geometry.keys()),
    }
    log(
        f"Exportación completada: {output_glb_path} ({stats['size_mb']} MB, "
        f"{stats['faces']} caras, textura={baked_texture}, "
        f"dims={size_x * 100:.1f}x{size_y * 100:.1f}x{thickness_m * 100:.1f} cm)"
    )
    return stats


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Pipeline de fotogrametría Escáner 3D -> .glb")
    parser.add_argument("--input-dir", required=True, type=Path, help="Carpeta con imágenes o .zip del Dataset")
    parser.add_argument("--output-dir", required=True, type=Path, help="Carpeta de salida para el archivo .glb")
    parser.add_argument("--work-dir", type=Path, default=Path("/tmp/escaner3d_work"), help="Directorio de trabajo temporal")
    parser.add_argument("--max-faces", type=int, default=40000, help="Límite máximo de triángulos del .glb")
    parser.add_argument("--rembg-model", type=str, default="u2net", help="Modelo de rembg para recorte de fondo")
    parser.add_argument("--skip-rembg", action="store_true", help="Omitir generación de máscaras con rembg")
    parser.add_argument(
        "--mask-sfm",
        action="store_true",
        help="Aplicar máscaras rembg también antes de SfM (útil solo si el objeto gira sobre plato giratorio)",
    )
    parser.add_argument("--skip-colmap", action="store_true", help="Omitir COLMAP y usar una malla .ply existente en --mesh-path")
    parser.add_argument("--mesh-path", type=Path, default=None, help="Ruta a una malla .ply/.obj si se usa --skip-colmap")
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    args.work_dir.mkdir(parents=True, exist_ok=True)
    args.output_dir.mkdir(parents=True, exist_ok=True)

    images_dir, metadata = prepare_dataset(args.input_dir, args.work_dir)
    product_id = metadata.get("productId") or args.input_dir.name or "producto"
    product_type = metadata.get("productType", "wall_frame")
    colmap_dir = args.work_dir / "colmap"

    if args.skip_colmap:
        if not args.mesh_path or not args.mesh_path.exists():
            raise FileNotFoundError("Con --skip-colmap debes indicar una ruta válida en --mesh-path.")
        mesh_path = args.mesh_path
    else:
        sfm_masks_dir: Optional[Path] = None
        if args.mask_sfm and not args.skip_rembg:
            sfm_masks_dir = generate_masks(images_dir, args.work_dir / "masks", model_name=args.rembg_model)
        mesh_path = run_colmap_pipeline(
            images_dir,
            colmap_dir,
            sfm_masks_dir=sfm_masks_dir,
            rembg_model=None if args.skip_rembg else args.rembg_model,
            apply_dense_masks=not args.skip_rembg,
            product_type=product_type,
        )

    output_glb = args.output_dir / f"{product_id}.glb"
    stats = postprocess_and_export_glb(
        mesh_path=mesh_path,
        metadata=metadata,
        output_glb_path=output_glb,
        max_faces=args.max_faces,
        colmap_dir=colmap_dir if colmap_dir.exists() else None,
    )

    stats_path = args.output_dir / f"{product_id}_stats.json"
    stats_path.write_text(json.dumps(stats, indent=2, ensure_ascii=False), encoding="utf-8")
    log(f"Resumen guardado en {stats_path}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
