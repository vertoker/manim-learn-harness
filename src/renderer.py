"""Render a bounded, declarative lesson scene using Manim Community."""

import ast
import json
import math
import re
import shutil
import sys
import tempfile
from pathlib import Path

import av
import manimpango
import numpy as np
from manim import (
    Arc, Arrow, Axes, Circle, Create, Dot, Ellipse, FadeIn, FadeOut, Indicate,
    Line, ManimColor, Polygon, Rectangle, Rotate, Scene, Sector, Text,
    Transform, VGroup, VMobject, Write, tempconfig,
)

PALETTE = {
    "white": "#F1F4F8", "gray": "#8E9BB0", "blue": "#58B6FF",
    "teal": "#45D9D0", "green": "#70DB9A", "yellow": "#F9D76A",
    "orange": "#FFA963", "red": "#FA777E", "pink": "#F091C5", "purple": "#B6A0FF",
}
BACKGROUND = "#101622"
IDENTIFIER = re.compile(r"^[A-Za-z][A-Za-z0-9_]{0,39}$")
FONTS = set(manimpango.list_fonts())


def choose_font(*names):
    return next((name for name in names if name in FONTS), "sans-serif")


NORMAL_FONT = choose_font("Segoe UI", "DejaVu Sans", "Noto Sans", "Arial", "Helvetica")
MATH_FONT = choose_font("Cambria Math", "STIX Two Math", "DejaVu Serif", "Noto Sans Math", NORMAL_FONT)


def require(condition, message):
    if not condition:
        raise ValueError(message)


def object_fields(value, allowed, label):
    require(isinstance(value, dict), f"{label} must be an object")
    extra = set(value) - set(allowed)
    require(not extra, f"Unknown {label} fields: {', '.join(sorted(extra))}")
    return value


def number(value, name, low, high):
    require(type(value) in (int, float) and math.isfinite(value) and low <= value <= high,
            f"{name} must be a finite number between {low} and {high}")
    return float(value)


def point(value, name="point"):
    require(isinstance(value, list) and len(value) == 2, f"{name} must be [x,y]")
    return np.array([number(entry, name, -30, 30) for entry in value] + [0.0])


def color(value):
    require(isinstance(value, str), "color must be a string")
    code = PALETTE.get(value.lower(), value)
    require(re.fullmatch(r"#[0-9a-fA-F]{6}", code) is not None, f"Unknown color: {value}")
    return ManimColor(code)


def axis_range(value, name, with_step=True):
    require(isinstance(value, list) and len(value) == (3 if with_step else 2), f"Invalid {name}")
    limits = [number(entry, name, -100, 100) for entry in value[:2]]
    require(limits[0] < limits[1], f"{name} minimum must be smaller than maximum")
    if with_step:
        limits.append(number(value[2], f"{name} step", 0.05, 100))
        require((limits[1] - limits[0]) / limits[2] <= 40, f"Too many {name} ticks")
    return limits


def plot_function(expression, limits):
    """Interpret arithmetic AST nodes, never eval or arbitrary Python names."""
    require(isinstance(expression, str) and 0 < len(expression) <= 120, "Invalid plot expression")
    tree = ast.parse(expression, mode="eval")
    require(sum(1 for _ in ast.walk(tree)) <= 55, "Plot expression is too complex")
    functions = {name: getattr(math, name) for name in ("sin", "cos", "tan", "exp", "log", "sqrt")}
    functions["abs"] = abs

    def evaluate(node, x):
        if isinstance(node, ast.Constant):
            return number(node.value, "plot constant", -10000, 10000)
        if isinstance(node, ast.Name) and node.id in ("x", "pi", "e"):
            return {"x": x, "pi": math.pi, "e": math.e}[node.id]
        if isinstance(node, ast.UnaryOp) and isinstance(node.op, (ast.UAdd, ast.USub)):
            value = evaluate(node.operand, x)
            return -value if isinstance(node.op, ast.USub) else value
        if isinstance(node, ast.BinOp):
            left, right = evaluate(node.left, x), evaluate(node.right, x)
            if isinstance(node.op, ast.Add): return left + right
            if isinstance(node.op, ast.Sub): return left - right
            if isinstance(node.op, ast.Mult): return left * right
            if isinstance(node.op, ast.Div): return left / right
            if isinstance(node.op, ast.Pow):
                require(abs(right) <= 12 and abs(left) <= 10000, "Plot exponent is too large")
                return left ** right
        if (isinstance(node, ast.Call) and isinstance(node.func, ast.Name)
                and node.func.id in functions and len(node.args) == 1 and not node.keywords):
            return functions[node.func.id](evaluate(node.args[0], x))
        raise ValueError("Unsupported plot expression. Use x, arithmetic, and listed math functions.")

    def function(x):
        result = evaluate(tree.body, float(x))
        return number(result, "plot result", -10000, 10000)

    for x in np.linspace(*limits, 101):
        function(x)
    return function


class LessonScene(Scene):
    plan = None

    def construct(self):
        plan = object_fields(self.plan, ("objects", "steps"), "scene")
        spec = plan.get("objects")
        steps = plan.get("steps")
        require(isinstance(spec, dict) and 1 <= len(spec) <= 80, "Define 1–80 objects")
        require(isinstance(steps, list) and 1 <= len(steps) <= 45, "Define 1–45 steps")
        self.objects = {}
        self.visible = set()
        self.chapters = []
        duration = 0
        has_content = False
        for step in steps:
            object_fields(step, ("chapter", "duration", "actions"), "step")
            duration += number(step.get("duration"), "duration", 0.1, 8)
            require(isinstance(step.get("actions"), list) and len(step["actions"]) <= 16,
                    "Each step needs an actions list with at most 16 actions")
            has_content |= any(isinstance(action, dict) and action.get("op") in ("show", "draw") for action in step["actions"])
        require(0.5 <= duration <= 60, "Total duration must be between 0.5 and 60 seconds")
        require(has_content, "The scene must show at least one object")
        for object_id, definition in spec.items():
            require(IDENTIFIER.fullmatch(object_id) is not None, f"Invalid object ID {object_id}")
            self.objects[object_id] = self.make_object(definition, object_id)
        for step in steps:
            self.animate_step(step)
        require(self.chapters or self.time > 0, "Animation did not advance")

    def mapped_point(self, value, axes):
        coords = point(value)
        if axes is None:
            return coords
        require(isinstance(axes, str) and isinstance(self.objects.get(axes), Axes),
                f"Unknown axes {axes}. Define axes before dependent objects.")
        return self.objects[axes].c2p(coords[0], coords[1])

    def make_object(self, spec, object_id):
        require(isinstance(spec, dict), f"Object {object_id} must have a type")
        kind = spec.get("type")
        common = ("type", "color", "stroke")
        definitions = {
            "text": ("text", "at", "size"), "math": ("text", "at", "size"),
            "circle": ("at", "radius", "axes", "fill"), "dot": ("at", "radius", "axes"),
            "ellipse": ("at", "width", "height", "axes", "fill"),
            "rect": ("at", "width", "height", "axes", "fill"),
            "line": ("start", "end", "axes"), "arrow": ("start", "end", "axes"),
            "polygon": ("points", "axes", "fill"), "polyline": ("points", "axes"),
            "axes": ("at", "x_range", "y_range", "width", "height"),
            "plot": ("axes", "expression", "x_range"),
            "arc": ("at", "radius", "start_angle", "angle"),
            "sector": ("at", "radius", "start_angle", "angle", "fill"),
            "grid": ("at", "width", "height", "spacing"),
        }
        require(isinstance(kind, str) and kind in definitions, f"Unknown object type: {kind}")
        object_fields(spec, common + definitions[kind], f"object {object_id}")
        ink = color(spec.get("color", "gray" if kind in ("axes", "grid") else "white"))
        stroke = number(spec.get("stroke", 3), "stroke", 1, 12)
        fill = number(spec.get("fill", 0), "fill", 0, 1)
        size = lambda key, default: number(spec.get(key, default), key, 0.05, 14)
        mapped = lambda value: self.mapped_point(value, spec.get("axes"))
        at = lambda: mapped(spec.get("at", [0, 0]))
        style = {"color": ink, "stroke_width": stroke}
        if kind in ("text", "math"):
            label = spec.get("text")
            require(isinstance(label, str) and 0 < len(label) <= 180 and label.strip(), "Invalid text label")
            font = MATH_FONT if kind == "math" else NORMAL_FONT
            return Text(label, font=font, font_size=number(spec.get("size", 38), "size", 18, 84), color=ink).move_to(at())
        if kind == "circle": return Circle(radius=size("radius", 1), fill_opacity=fill, **style).move_to(at())
        if kind == "dot": return Dot(point=at(), radius=size("radius", 0.09), color=ink)
        if kind in ("ellipse", "rect"):
            shape = Ellipse if kind == "ellipse" else Rectangle
            return shape(width=size("width", 2), height=size("height", 1), fill_opacity=fill, **style).move_to(at())
        if kind in ("line", "arrow"):
            start, end = mapped(spec.get("start")), mapped(spec.get("end"))
            require(np.linalg.norm(end - start) > 0.001, "Line endpoints must differ")
            return Arrow(start, end, buff=0, **style) if kind == "arrow" else Line(start, end, **style)
        if kind in ("polygon", "polyline"):
            values = spec.get("points")
            require(isinstance(values, list) and (3 if kind == "polygon" else 2) <= len(values) <= 80,
                    "Invalid number of polygon/polyline points")
            points = [mapped(p) for p in values]
            return Polygon(*points, fill_opacity=fill, **style) if kind == "polygon" else VMobject(**style).set_points_as_corners(points)
        if kind == "axes":
            return Axes(x_range=axis_range(spec.get("x_range"), "x_range"),
                        y_range=axis_range(spec.get("y_range"), "y_range"),
                        x_length=size("width", 8), y_length=size("height", 5),
                        axis_config={"color": ink, "stroke_width": stroke}, tips=False).move_to(at())
        if kind == "plot":
            axes_id = spec.get("axes")
            require(isinstance(axes_id, str) and isinstance(self.objects.get(axes_id), Axes), "Plot must reference previously defined axes")
            limits = axis_range(spec.get("x_range"), "x_range", False)
            fn = plot_function(spec.get("expression"), limits)
            return self.objects[axes_id].plot(fn, x_range=[*limits, (limits[1] - limits[0]) / 150], color=ink, stroke_width=stroke)
        if kind in ("arc", "sector"):
            angle = math.radians(number(spec.get("angle", 90), "angle", -360, 360))
            start = math.radians(number(spec.get("start_angle", 0), "start_angle", -360, 360))
            if kind == "arc":
                return Arc(radius=size("radius", 1), start_angle=start, angle=angle, arc_center=at(), **style)
            return Sector(outer_radius=size("radius", 1), start_angle=start, angle=angle, fill_opacity=fill, **style).shift(at())
        width, height = size("width", 10), size("height", 6)
        spacing = number(spec.get("spacing", 1), "spacing", 0.25, 2)
        lines = [Line([x, -height / 2, 0], [x, height / 2, 0], **style) for x in np.arange(-width / 2, width / 2 + 0.001, spacing)]
        lines += [Line([-width / 2, y, 0], [width / 2, y, 0], **style) for y in np.arange(-height / 2, height / 2 + 0.001, spacing)]
        return VGroup(*lines).move_to(at())

    def animate_step(self, step):
        if "chapter" in step:
            label = step["chapter"]
            require(isinstance(label, str) and 0 < len(label.strip()) <= 80, "Invalid chapter label")
            self.chapters.append({"label": label.strip(), "time": round(self.time, 3)})
        animations, acted = [], set()
        for action in step["actions"]:
            require(isinstance(action, dict), "Action must be an object")
            op, object_id = action.get("op"), action.get("id")
            require(isinstance(object_id, str) and object_id in self.objects, f"Unknown action object {object_id}")
            require(object_id not in acted, f"Use only one action per object per step: {object_id}")
            acted.add(object_id)
            obj = self.objects[object_id]
            fields = {"show": (), "draw": (), "hide": (), "indicate": (), "transform": ("target",),
                      "move": ("to",), "shift": ("by",), "rotate": ("angle", "about"), "scale": ("factor",), "color": ("color",)}
            require(isinstance(op, str) and op in fields, f"Unknown action {op}")
            object_fields(action, ("op", "id") + fields[op], "action")
            if op in ("show", "draw"):
                require(object_id not in self.visible, f"{object_id} is already visible")
                self.visible.add(object_id)
                animations.append(FadeIn(obj) if op == "show" else Write(obj) if isinstance(obj, Text) else Create(obj))
                continue
            require(object_id in self.visible, f"Show {object_id} before {op}")
            if op == "hide":
                self.visible.remove(object_id)
                animation = FadeOut(obj)
            elif op == "indicate": animation = Indicate(obj, color=color("yellow"))
            elif op == "transform":
                target = action.get("target")
                require(isinstance(target, str) and target in self.objects and target not in self.visible and target != object_id,
                        "Transform target must be a hidden, different object")
                animation = Transform(obj, self.objects[target].copy())
            elif op == "move": animation = obj.animate.move_to(point(action.get("to")))
            elif op == "shift": animation = obj.animate.shift(point(action.get("by")))
            elif op == "rotate":
                degrees = number(action.get("angle"), "angle", -720, 720)
                about = point(action["about"]) if "about" in action else obj.get_center()
                animation = Rotate(obj, angle=math.radians(degrees), about_point=about)
            elif op == "scale": animation = obj.animate.scale(number(action.get("factor"), "factor", 0.1, 8))
            else: animation = obj.animate.set_color(color(action.get("color")))
            animations.append(animation)
        if animations:
            self.play(*animations, run_time=step["duration"])
        else:
            self.wait(step["duration"])


def render(directory):
    plan = json.loads((directory / "scene.json").read_text(encoding="utf-8"))
    with tempfile.TemporaryDirectory(prefix="manim-work-", dir=directory) as temporary:
        with tempconfig({"media_dir": temporary, "output_file": "lesson", "pixel_width": 1280,
                         "pixel_height": 720, "frame_rate": 24, "background_color": BACKGROUND,
                         "disable_caching": True, "write_to_movie": True, "format": "mp4",
                         "progress_bar": "none", "verbosity": "WARNING", "renderer": "cairo"}):
            scene = LessonScene()
            scene.plan = plan
            scene.render()
            source = Path(scene.renderer.file_writer.movie_file_path)
            shutil.copyfile(source, directory / "animation.mp4")
    with av.open(str(directory / "animation.mp4")) as container:
        stream = container.streams.video[0]
        duration = float(stream.duration * stream.time_base) if stream.duration else float(container.duration / av.time_base)
        require(0 < duration <= 62 and stream.width == 1280 and stream.height == 720, "Unexpected video dimensions or duration")
        first_frame = next(container.decode(video=0), None)
        require(first_frame is not None, "Video could not be decoded")
        container.seek(int(max(0, duration - 0.5) * av.time_base))
        require(next(container.decode(video=0), None) is not None, "Video end could not be decoded")
    chapters = scene.chapters
    if not chapters or chapters[0]["time"] > 0.02:
        chapters.insert(0, {"label": "Start", "time": 0})
    (directory / "render-info.json").write_text(json.dumps({"duration": duration, "width": 1280, "height": 720, "chapters": chapters}, ensure_ascii=False), encoding="utf-8")


if __name__ == "__main__":
    try:
        render(Path(sys.argv[1]).resolve())
    except Exception as error:
        print(f"Scene error: {error}", file=sys.stderr)
        raise
