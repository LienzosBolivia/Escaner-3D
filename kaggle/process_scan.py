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
            Image.fromarray(binary_mask, mode="L").save(mask_path)

        if idx % 10 == 0 or idx == len(image_files):
            log(f"Máscaras generadas: {idx}/{len(image_files)}")

    return masks_dir


def mesh_point_cloud(fused_ply: Path, meshed_ply: Path) -> Path:
    """Reconstruye una malla Poisson a partir de la nube de puntos densa fused.ply."""
    headless_env = os.environ.copy()
    headless_env.setdefault("QT_QPA_PLATFORM", "offscreen")

    # 1. Intentar pycolmap.poisson_meshing si está disponible
    try:
        import pycolmap

        if hasattr(pycolmap, "poisson_meshing"):
            log("Generando malla con pycolmap.poisson_meshing...")
            used_options = False
            if hasattr(pycolmap, "PoissonMeshingOptions"):
                try:
                    opts = pycolmap.PoissonMeshingOptions(trim=7)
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
            log("Generando malla con CLI 'colmap poisson_mesher'...")
            run_cmd(
                [
                    "colmap", "poisson_mesher",
                    "--input_path", str(fused_ply),
                    "--output_path", str(meshed_ply),
                    "--PoissonMeshing.trim", "7",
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

        return mesh_point_cloud(fused_ply, meshed_ply)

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

    return mesh_point_cloud(fused_ply, meshed_ply)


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


def create_uv_plane(width_m: float, height_m: float, z_offset: float, name: str, rgba: Tuple[int, int, int, int]):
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
    material = PBRMaterial(name=f"{name}_Material", baseColorTexture=tex_img, roughnessFactor=0.85, metallicFactor=0.0)
    visual = TextureVisuals(uv=uvs, image=tex_img, material=material)

    plane = trimesh.Trimesh(vertices=vertices, faces=faces, visual=visual, process=False)
    plane.metadata["name"] = name
    return plane


def postprocess_and_export_glb(
    mesh_path: Path,
    metadata: Dict,
    output_glb_path: Path,
    max_faces: int = 40000,
) -> Dict:
    """Limpia la malla, escala a metros, añade CanvasPlane/BackPlane y exporta .glb."""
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

    # Conservar solo el componente conectado principal (elimina ruido flotante)
    components = mesh.split(only_watertight=False)
    if len(components) > 1:
        mesh = max(components, key=lambda c: len(c.faces))
        log(f"Se conservaron las caras del componente principal ({len(mesh.faces)} caras).")

    mesh = simplify_mesh(mesh, max_faces=max_faces)

    # Centrar en el origen
    centroid = mesh.bounds.mean(axis=0)
    mesh.apply_translation(-centroid)

    # Escalar a metros si hay dimensiones físicas de referencia en metadata.json
    inner_w_cm = metadata.get("innerWidthCm")
    inner_h_cm = metadata.get("innerHeightCm")
    if inner_w_cm and inner_h_cm:
        target_major_m = max(float(inner_w_cm), float(inner_h_cm)) / 100.0
        extents = mesh.extents
        current_major = max(float(extents[0]), float(extents[1]))
        if current_major > 1e-6:
            # Estimación conservadora para marcos: el borde exterior suele ser ~1.18x la abertura interna
            scale_factor = (target_major_m * 1.18) / current_major
            mesh.apply_scale(scale_factor)
            log(f"Malla escalada con factor {scale_factor:.4f} usando referencia interna ({inner_w_cm}x{inner_h_cm} cm).")

    scene = trimesh.Scene()
    scene.add_geometry(mesh, node_name="ProductMesh", geom_name="ProductMesh")

    product_type = metadata.get("productType", "wall_frame")
    bounds = mesh.bounds
    z_min, z_max = float(bounds[0][2]), float(bounds[1][2])
    size_x = float(bounds[1][0] - bounds[0][0])
    size_y = float(bounds[1][1] - bounds[0][1])

    # Plano central para marcos vacíos (CanvasPlane)
    if product_type == "wall_frame" and metadata.get("addCanvasPlane", True):
        if inner_w_cm and inner_h_cm:
            cw = float(inner_w_cm) / 100.0
            ch = float(inner_h_cm) / 100.0
        else:
            cw = size_x * 0.78
            ch = size_y * 0.78
        z_canvas = z_min + (z_max - z_min) * 0.45
        canvas_plane = create_uv_plane(
            width_m=cw,
            height_m=ch,
            z_offset=z_canvas,
            name="CanvasPlane",
            rgba=(245, 245, 240, 255),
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
        )
        scene.add_geometry(back_plane, node_name="BackPlane", geom_name="BackPlane")
        log(f"Plano trasero 'BackPlane' añadido (z={z_min:.3f}m).")

    output_glb_path.parent.mkdir(parents=True, exist_ok=True)
    scene.export(str(output_glb_path), file_type="glb")

    glb_size_mb = output_glb_path.stat().st_size / (1024 * 1024)
    stats = {
        "output_glb": str(output_glb_path),
        "vertices": int(len(mesh.vertices)),
        "faces": int(len(mesh.faces)),
        "size_mb": round(glb_size_mb, 2),
        "nodes": list(scene.geometry.keys()),
    }
    log(f"Exportación completada: {output_glb_path} ({stats['size_mb']} MB, {stats['faces']} caras)")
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
            args.work_dir / "colmap",
            sfm_masks_dir=sfm_masks_dir,
            rembg_model=None if args.skip_rembg else args.rembg_model,
            apply_dense_masks=not args.skip_rembg,
        )

    output_glb = args.output_dir / f"{product_id}.glb"
    stats = postprocess_and_export_glb(
        mesh_path=mesh_path,
        metadata=metadata,
        output_glb_path=output_glb,
        max_faces=args.max_faces,
    )

    stats_path = args.output_dir / f"{product_id}_stats.json"
    stats_path.write_text(json.dumps(stats, indent=2, ensure_ascii=False), encoding="utf-8")
    log(f"Resumen guardado en {stats_path}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
