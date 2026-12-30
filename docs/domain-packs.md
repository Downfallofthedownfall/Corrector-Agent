# Domain Pack 与 Course Profile

学科差异和课程规则分开配置：

| 概念 | 管什么 | 例子 | 位置 |
|---|---|---|---|
| **Domain Pack** | 学科知识：核对维度、常见错误、可用的核验手段 | physics、math、programming、writing | 内置 `packages/domain-packs/<id>/`；用户自定义放在 `~/.corrector/domain-packs/<id>/` |
| **Course Profile** | 某门课的规则：抬头字段、每周必交项、路径规则、报告语言 | "Physik I WiSe"：抬头需要姓名、学号、组号；每周必交公式表；`W45 → Blatt03` | `~/.corrector/courses/<id>.yaml`（**不进仓库**，可能含课程信息） |

`JobInput` 增加 `course?: string` 字段（见 [04](04-data-model.md)）。两者合并后，由 `corrector_job_info` 返回给模型。

没有指定 `domainPack`、Course Profile 也没指定时，提交里只要出现源码文件（`.py`、`.ipynb`、`.js` 等）就按 `programming` 处理；其他情况保持未指定，避免在物理/数学/写作之间瞎猜。

## Domain Pack 格式

```
<id>/
├─ pack.yaml        # 元数据 + 机器可读的规则
├─ checklist.md     # 给模型的核对清单（按维度）
├─ errors.md        # 常见错误目录（带反例），可选
└─ examples/        # few-shot 示例：一个发现的好写法和坏写法，可选
```

`pack.yaml`：
```yaml
id: physics
name: { de: Physik, zh: 物理, en: Physics }
detect:                       # 自动识别（打分，最高者胜出，可手动覆盖）
  fileTypes: [pdf, md, tex]
  keywords: [Kraft, Energie, Impuls, Schwingung, Potential, force, energy, momentum]
reviewDimensions: [completeness, result, derivation, method, reasoning, notation, units, approximation, language]
verification:
  numeric: true               # 要求所有数值结果都有 Verification
  symbolic: optional          # 可用 SymPy
  units: true                 # 关键公式做量纲检查
  tests: false
compute:
  pythonPackages: [numpy, sympy, scipy]   # 沙箱镜像里要预装
network: []                   # 允许访问的域名（默认不允许联网）
formalChecks:                 # 通用形式项；课程相关的放 Course Profile
  - id: placeholders
    patterns: ['\?\?\?', 'TODO', 'xxx']
  - id: truncated-content
  - id: foreign-language-fragments
```

Course Profile：
```yaml
id: physik-1
domainPack: physics
reportLang: de
header:
  required: [name, studentId, submissionGroup, tutorialGroup]
requiredItems:
  - id: formelsammlung
    matchTask: { titleRegex: 'Formelsammlung' }
    note: Jede Woche Pflicht (1 P.)
paths:
  submission: '{student}/{subject}/{subject} W{week}.pdf'
  assignment: 'Ubungen/{subjectDir}/*Blatt{sheet:02d}.pdf'
  weekToSheet: { 45: 3, 46: 4, 47: 5 }   # 显式映射，不做线性推断
dueDate:
  fromAssignment: 'Abgabe .* bis zum (?<date>\d{2}\.\d{2}\.\d{4}), (?<time>\d{2}:\d{2})'
```

---

## 内置 pack：`physics`

**checklist.md 要点**
- 先写坐标系和正方向，再写含符号的方程；初始条件的符号要与方向一致，例如"朝平衡位置运动"意味着 $\dot x(0)$ 与 $x(0)$ 异号
- 受力图：每个力都要画出方向；法向力垂直于接触面、**指向被研究的物体**；摩擦力与相对运动或运动趋势相反
- 向量和标量：点积是标量；不要写"向量 = 标量"；分量方程与向量方程不要混写
- 极坐标和柱坐标：$\vec e_r=(\cos\varphi,\sin\varphi)$，$\vec e_\varphi=(-\sin\varphi,\cos\varphi)$，$\dot{\vec e}_r=\dot\varphi\,\vec e_\varphi$，$\dot{\vec e}_\varphi=-\dot\varphi\,\vec e_r$；加速度 $(\ddot r-r\dot\varphi^2)\vec e_r+(2\dot r\dot\varphi+r\ddot\varphi)\vec e_\varphi$。不能对坐标元组 $(r,\varphi)$ 逐分量求导
- 球坐标的极角 $\theta$ 从 $z$ 轴量起，纬度 $=90°-\theta$；草图上标出的角度要与定义一致
- 牛顿定律：引用要准确。"重力等于万有引力"不是第三定律；受力平衡只需 $\sum\vec F=0$
- 能量：非保守力的功要单独计入；求最大速度时要论证 $a=0$ 的位置
- 振动：$\omega$、$f$、$T$ 不要混淆，题目问"频率"时要给出 Hz；阻尼振幅 $\propto e^{-\gamma t}$，$\gamma=b/(2m)$；阻尼周期 $T_d$ 与无阻尼周期 $T_0$ 的关系要说明
- 保守场：判据是"存在势函数"或"旋度为零（单连通域）"；只算一条闭合路径功为零，不足以证明
- 近似：小角度近似等要写明并给出依据；有效数字要合理
- 单位：全程带单位，或在开头声明"下文省略单位"；换算单位时幂次也要一起换（Å² → m²）
- 极限：只在确实需要时写 $\lim$，比如函数在该点无定义；连续点可以直接代入

**errors.md**（摘录，均来自实战）
- 用"走过的路程占比 × 周期"求简谐振动的时间（速度不是常数）
- 在 $r=r_0$ 这一点上"确定"抛物线近似的 $k$（该点 $(r-r_0)^2=0$，不含 $k$ 的信息）
- $\frac{d}{dt}(\vec v\cdot\vec v)$ 被称为"加速度"
- 最终结果正确，但代入那一行数值错了一个数量级

## 内置 pack：`math`

- 证明的逻辑方向：只证了"⇐"却声称"⇔"；从两边分别推到中间时，每一步都必须是等价变形
- 量词和定义域：除以可能为零的量；开平方的符号；$\arccos$、$\arctan$ 的值域与象限
- 边界情况和反例
- 核验：用 SymPy 化简、求导、积分；数值抽样检验恒等式
- `verification.symbolic: true`

## 内置 pack：`programming`

- 按文本读，不做视觉抽取：Jupyter notebook 由 `corrector_extract_text` 解析 cell、代码和输出；源码用 `lineNumbers: true` 读并引用行号。`corrector_render_pages` 只用于 PDF/图片，对代码和 notebook 会拒绝
- 在沙箱里运行测试：`pytest -q`、`npm test` 等，命令由 Course Profile 或仓库配置决定；**默认禁止联网**
- 维度：正确性（测试和边界）、健壮性（错误处理）、复杂度、可读性、风格，以及安全问题（注入、硬编码密钥）
- 具体修改写成 `Finding.codeEdits`：普通文件用 `startLine`/`endLine`，notebook 用 `cell`。发布 PR 时作为独立的 "suggested fixes" commit；发布已有 PR 的行内评审时变成 GitHub suggestion
- 首选 PR 评审子模式（行内评论），见 [06](06-feedback-modes.md#3b-在已有-pr-上做代码评审inlinecomments-true)
- `verification.tests: true`；`Verification.kind = 'test'` 记录命令、退出码和失败用例

## 内置 pack：`writing`

- 维度：论点是否清晰、论证结构、证据与引用、段落衔接、语法拼写、语气和体裁
- 不做抄袭检测（非目标）
- `verification.numeric: false`；语言检查可接 LanguageTool 一类的本地服务（可选，需要在 `network` 里声明域名）

## 自定义 pack

用户可以在 GUI 里复制一个内置 pack 再修改。`pack.yaml` 用 zod 校验，`checklist.md` 和 `errors.md` 原样交给模型。不建议在 pack 里写可执行脚本；确实需要（例如特定的测试命令）时，只能通过 `corrector_compute` 在沙箱里运行。
