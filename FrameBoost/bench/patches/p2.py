def statflow():
    """고정 영역 보호를 움직임이 거의 없는 곳에서만 적용(흐릿한 배경이 패닝될 때 오판 방지)"""
    R("    '  col = mix(col, mix(sa, sb, t), m.r);\\n' +", "    '  col = mix(col, mix(sa, sb, t), m.r * (1.0 - smoothstep(0.5, 2.0, length(mix(f, -g, 0.5) * px))));\\n' +")
def statflow2():
    R("    '  col = mix(col, mix(sa, sb, t), m.r);\\n' +", "    '  col = mix(col, mix(sa, sb, t), m.r * (1.0 - smoothstep(0.25, 1.0, length(mix(f, -g, 0.5) * px))));\\n' +")
def badhi():
    R("smoothstep(0.6, 0.9, texture(bad, uv).r)", "smoothstep(0.85, 1.0, texture(bad, uv).r)")
