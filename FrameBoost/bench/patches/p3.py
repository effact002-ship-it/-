def statg():
    """고정 영역 보호: 화면 전체 이동(패닝)이 없으면 그대로, 패닝 중이면 움직임이 거의 없는 곳에서만"""
    R("    'uniform float t; uniform vec2 px;\\n' +", "    'uniform float t; uniform vec2 px; uniform float gpan;\\n' +")
    R("    '  col = mix(col, mix(sa, sb, t), m.r);\\n' +", "    '  col = mix(col, mix(sa, sb, t), m.r * mix(1.0, 1.0 - smoothstep(0.5, 2.0, length(mix(f, -g, 0.5) * px)), smoothstep(1.0, 3.0, gpan)));\\n' +")
    R("  function computeProj(st, gs) {", "  function computeProj(st, gs) {\n    st.gpan = Math.sqrt(gs[0] * gs[0] * capW * capW + gs[1] * gs[1] * capH * capH);")
    R("    gl.uniform1i(U(P.interp, 'proj'), 6);", "    gl.uniform1i(U(P.interp, 'proj'), 6);\n    gl.uniform1f(U(P.interp, 'gpan'), st.gpan || 0);")
