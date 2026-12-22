# 业界洞察与优化记录

每一轮：看别人怎么做 → 对照自己差在哪 → 只改看得见差别的几处。

## 第 1 轮（2026-12-22）：电视上看得清、按得明白

| 别人怎么做 | 我们原来 | 改成 |
| --- | --- | --- |
| 电视外圈 5% 可能被切掉，文字和当前按钮要全部在里面（[Android TV](https://developer.android.com/training/tv/playback/compose/layouts)、[Fire TV](https://developer.amazon.com/docs/fire-tv/design-and-user-experience-guidelines.html)） | 左右只留 3.3%，开场说明离底边 1.8% | 左右 96、上下 56（按 1920×1080），开场说明也移进来，字加大加深 |
| 按下遥控器时，屏幕上的按钮要短暂变成"按下"的样子（Fire TV） | 只有手指点才有反应，遥控器按了按钮不动 | 遥控器、手势、说话都会让对应的按钮按下去 |
| 动作的反馈要短、要马上看见（[game feel](https://itch.io/blog/1059831/making-a-game-feel-juicy-with-simple-effects)） | 一关要按几下，看不出来 | 按钮上方有小圆点，按一下亮一颗 |
| 电视离人约三米，字要大或者少（Android TV） | 按钮上的英文偏小 | 加大一成 |

自己加的：七秒没人动，按钮晃一晃、箭头回来；九秒左右 Mochi 招招手。最多叫三次，不催。

## 下一轮候选

- 中途退出以后，回来能接着玩。
- 结尾带走一张纪念图。
