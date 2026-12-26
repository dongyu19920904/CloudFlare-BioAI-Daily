import test from 'node:test';
import assert from 'node:assert/strict';
import { assembleBioDailyMarkdown, assertBioDailyBodySources, parseBioDailySummary, prepareBioDailyPlainEditingInput, parseBioDailyPlainEditingResult, buildBioDailyCandidateBudget, readBioDailyPreviewCache, restoreBioDailySourceMedia, isBioDailyPaperCandidate, deduplicateBioDailyNews } from '../src/bioDailyMarkdown.js';
import { getSystemPromptSummarizationStepOne } from '../src/prompt/summarizationPromptStepZero.js';

test('daily assembly preserves source, evidence and media but removes the generated preamble', () => {
    const body = '## **🔥 今日焦点 TOP 1**\n### 1. 一项研究\n**观察到关联。** [队列数据](https://example.org/study)不证明因果。\n来源类型 / 证据阶段 / 可信度：中\n![研究配图](https://example.org/image.png)';
    const output = assembleBioDailyMarkdown('## 快速导航\n旧前言\n\n' + body, '事实。\n变化。\n先核查研究。');
    assert.ok(output.endsWith(body));
    assert.equal((output.match(/## \*\*今日摘要\*\*/g) || []).length, 1);
    assert.doesNotMatch(output, /快速导航|旧前言|今日ai资讯|utm_campaign/);
});

test('body source validation allows selection, but rejects missing or invented URLs', () => {
    const body = '## **🔥 今日焦点 TOP 1**\n\n### 1. 研究\n据[报道](https://example.org/study?a=1)，发现有待确认。';
    const sources = ['Source: https://example.org/study?a=1\nTitle: research', 'Unused: https://example.org/unused'];
    assert.doesNotThrow(() => assertBioDailyBodySources(body, sources));
    assert.doesNotThrow(() => assertBioDailyBodySources(body, ['The source is https://example.org/study?a=1. More details.']));
    assert.doesNotThrow(() => assertBioDailyBodySources(body, ['See https://example.org/study?a=1, for evidence.']));
    assert.throws(() => assertBioDailyBodySources(body.replace('?a=1', '?a=2'), sources), /source URL/);
    assert.throws(() => assertBioDailyBodySources(body + '\n\n### 2. 无来源\n研究。', sources), error => {
        assert.deepEqual(error.dailySourceDiagnostics, {item:2,reason:'missing_source'});
        return /omitted a source/.test(error.message);
    });
    assert.throws(() => assertBioDailyBodySources('只有一句话。', sources), /TOP section/);
    assert.throws(() => assertBioDailyBodySources(body, ['https://example.org/study?a=12']), /source URL/);
});

test('daily citations accept the project’s angle-delimited Markdown destination, not a hidden extra URL', () => {
    const heading = '## 今日焦点 TOP 1\n### 1. 工具\n';
    const url = 'https://github.com/agnikitha/retfound-cvd-screening';
    const selected = ['Url: ' + url];
    const citation = '[代码](<' + url + '>)';
    assert.doesNotThrow(() => assertBioDailyBodySources(heading + citation, selected));
    const mixed = heading + '[代码](' + url + ') 及 ' + citation.replace('screening', 'screening-fork');
    assert.throws(() => assertBioDailyBodySources(mixed, selected), /unknown_source/);
    for (const invalid of ['!' + citation, citation.replace('[代码]', '[图片: 代码]'), citation.replace('>)', ')')]) {
        assert.throws(() => assertBioDailyBodySources(heading + invalid, selected), /missing_source/);
    }
});

test('daily source identity includes balanced URL parentheses, query and the end of a structured URL', () => {
    const heading = '## 今日焦点 TOP 1\n### 1. 研究\n';
    for (const path of ['study(12)34?version=2&part=A', 'study(12)', 'study(12).', 'study(group(12))']) {
        const url = 'https://example.org/' + path;
        const inputs = ['Papers Title: test\nUrl: ' + url + '\nPublished: today'];
        const body = heading + '[报道](' + url + ' "数据来源")';
        assert.doesNotThrow(() => assertBioDailyBodySources(body, inputs));
        assert.throws(() => assertBioDailyBodySources(body.replace('12', '13'), inputs), /unknown_source/);
        assert.throws(() => assertBioDailyBodySources(heading + '[报道](https://example.org/study)', inputs), /unknown_source/);
        assert.throws(() => assertBioDailyBodySources(heading + '![配图](' + url + ')', inputs), /missing_source/);
        assert.throws(() => assertBioDailyBodySources(heading + '[![配图](' + url + ')](' + url + ')', inputs), /missing_source/);
        assert.throws(() => assertBioDailyBodySources(body + '[另文](' + url + 'x)', inputs), /unknown_source/);
    }
    const article = 'https://example.org/study(12)34?version=2';
    const selected = ['Url: ' + article];
    assert.throws(() => assertBioDailyBodySources(heading + '[报道](' + article + '0)', selected), /unknown_source/);
});

test('an exact structured source field does not confer source status on a shortened path', () => {
    const text = '## 今日焦点 TOP 1\n### 1. 研究\n[报道](https://example.org/data)';
    assert.throws(() => assertBioDailyBodySources(text, ['URL: https://example.org/data.']), /unknown_source/);
    assert.doesNotThrow(() => assertBioDailyBodySources(text, ['See https://example.org/data. More details.']));
});

test('a scheduled media hint cannot turn an image URL into a cited article', () => {
    const input = ['Url: https://example.org/data\n[图片: 研究配图 https://example.org/image.jpg]'];
    const body = '## 今日焦点 TOP 1\n### 1. 研究\n[报道](https://example.org/data)';
    assert.doesNotThrow(() => assertBioDailyBodySources(body + '\n![配图](https://example.org/image.jpg)', input));
    assert.throws(() => assertBioDailyBodySources(body.replace('/data', '/image.jpg'), input), /unknown_source/);
    assert.throws(() => assertBioDailyBodySources(body + '和[报道](<https://example.org/image.jpg>)', input), /unknown_source/);
});

test('summary parser accepts only three complete plain-text lines', () => {
    assert.equal(parseBioDailySummary('```text\n研究新发现。\n另一项进展。\n结果仍需验证。\n```'), '研究新发现。\n另一项进展。\n结果仍需验证。');
    assert.throws(() => parseBioDailySummary('只有一句。'), /three plain-text lines/);
    assert.throws(() => parseBioDailySummary('甲\n乙\n丙\n## 正文'), /three plain-text lines/);
    assert.throws(() => parseBioDailySummary('甲\n乙\n[新链接](https://invented.org)'), /three plain-text lines/);
});

test('plain editing extracts the complete short edition and preserves the source set', () => {
    const original = '## **🔥 今日焦点 TOP 1**\n\n### 1. 原稿\n[媒体报道](https://example.org/study)研究较复杂。';
    const body = '## **🔥 今日焦点 TOP 1**\n\n### 1. 小鼠研究有新发现\n据[报道](https://example.org/study)，小鼠中观察到变化，还不能推到人体。';
    const edited = parseBioDailyPlainEditingResult('## **今日摘要**\n\n```\n事实。\n变化。\n限制。\n```\n\n' + body, original);
    assert.equal(edited.body, body);
    assert.equal(edited.summary, '事实。\n变化。\n限制。');
    assert.deepEqual(parseBioDailyPlainEditingResult('```markdown\n## **今日摘要**\n\n```text\n事实。\n变化。\n限制。\n```\n\n' + body + '\n```', original), edited);
    assert.throws(() => parseBioDailyPlainEditingResult('只有三句话。', original), /complete body/);
    assert.throws(() => parseBioDailyPlainEditingResult('## **今日摘要**\n```\n甲\n乙\n丙\n```\n' + body.replace('example.org', 'invented.org'), original), /source URL/);
    assert.throws(() => parseBioDailyPlainEditingResult('## **今日摘要**\n```\n甲\n乙\n丙\n```\n## **🔥 今日焦点 TOP 1**\n### 1. 无来源\n没有链接。', original), /source URL/);
});

test('only TOP news has ranking numbers, not following product or project headings', () => {
    const input='## **🔥 今日焦点 TOP 1**\n\n### 1. 研究\n[报道](https://example.org/a)结果。\n\n## **⌘ 开源 TOP 项目**\n\n### 11. 工具\n[仓库](https://github.com/example/tool)用途。';
    const result=deduplicateBioDailyNews(input);
    assert.match(result,/### 1\. 研究/);
    assert.match(result,/### 工具/);
    assert.doesNotMatch(result,/### 11\./);
});

test('source evidence preserves full matching sources with the same protected links', () => {
    const original='## 今日焦点 TOP 1\n\n### 1. 工具\n\n[项目](https://github.com/test/age)';
    const input=prepareBioDailyPlainEditingInput(original,[
        'Project Name: age\nUrl: https://github.com/test/age\nDescription: estimates age',
        'Project Name: unrelated\nUrl: https://github.com/test/other',
        'Url: https://github.com/test/age\nFull evidence: '+'x'.repeat(1200),
    ]);
    assert.match(input.prompt,/原始来源事实核查材料/);
    assert.match(input.prompt,/Full evidence: x{1200}/);
    assert.match(input.prompt,/Description: estimates age/);
    assert.match(input.prompt,/Url: BIOAI_REF_1/);
    assert.doesNotMatch(input.prompt,/unrelated|https:\/\//);
    assert.equal(Object.keys(input.references).length,1);
});

test('generic cognitive-bias AI debate is not a biomedical paper candidate', () => {
    assert.equal(isBioDailyPaperCandidate({title:'AI debate and cognitive bias',text:'Organizing LLM debate helps human judges correct biases and cognition in general tasks.'}),false);
    assert.equal(isBioDailyPaperCandidate({title:'AI brain MRI for cognitive aging',text:'A neural network estimates brain age from human MRI.'}),true);
    assert.equal(isBioDailyPaperCandidate({title:'AI predicts biological ageing',text:'Machine learning measures ageing.'}),true);
});

test('plain editing protects long source and image URLs with reusable short references', () => {
    const original='## **🔥 今日焦点 TOP 1**\n\n### 1. 研究\n据[报道](https://example.org/long-path?oc=5&x=123)，结果待核实。\n\n[![原图](https://example.org/a.jpg "原图")](https://example.org/long-path?oc=5&x=123)';
    const input=prepareBioDailyPlainEditingInput(original);
    assert.doesNotMatch(input.prompt,/https?:/);
    assert.equal(Object.keys(input.references).length,2);
    const response='## **今日摘要**\n```\n甲\n乙\n丙\n```\n'+input.prompt;
    const edited=parseBioDailyPlainEditingResult(response,original,input.references);
    assert.equal(edited.body,original);
    assert.throws(()=>parseBioDailyPlainEditingResult(response.replace('BIOAI_REF_1','BIOAI_REF_999'),original,input.references),/invented a source reference/);
});

test('assembly keeps optional columns and does not manufacture unavailable material', () => {
    const body = '## **🔥 今日焦点 TOP 2**\n### 1. 甲\n甲。\n### 2. 乙\n乙。\n## **❓ 相关问题**\n### 能否外推？\n不能。';
    const output = assembleBioDailyMarkdown(body, '甲。\n乙。\n先核查。');
    assert.ok(output.endsWith(body));
    assert.doesNotMatch(output, /开源 TOP 项目|社媒精选|AI趣闻/);
});

test('candidate reservation uses actual selected sources without increasing collection or calls', () => {
    assert.match(buildBioDailyCandidateBudget([{ sourceType: 'project' }, { sourceType: 'project' }, { sourceType: 'socialMedia' }]), /开源 TOP 预留 2 条，为社媒精选预留 1 条/);
    assert.match(buildBioDailyCandidateBudget([{ sourceType: 'news' }]), /开源 TOP 预留 0 条，为社媒精选预留 0 条/);
});

test('preview reads only the requested dated source cache and never writes KV', async () => {
    const reads = [];
    const kv = {
        get: async (key, type) => {
            reads.push([key, type]);
            return key.endsWith('-news') ? [{ url: 'https://example.org/source' }] : null;
        },
        put: () => assert.fail('preview must not write KV'),
    };
    const result = await readBioDailyPreviewCache(kv, '2026-10-16', ['news', 'paper']);
    assert.deepEqual(reads, [['2026-10-16-news', 'json'], ['2026-10-16-paper', 'json']]);
    assert.equal(result.news.length, 1);
    assert.deepEqual(result.paper, []);
});

test('BioAI uses AI daily section order while retaining scientific and small-project boundaries', () => {
    const prompt = getSystemPromptSummarizationStepOne('2026-10-15');
    const sections = ['🔥 今日焦点 TOP 10', '⚡ 产品与功能更新', '🧪 前沿研究', '◎ 行业变化与个人影响', '⌘ 开源 TOP 项目', '◉ 社媒精选', '😄 AI趣闻', '❓ 相关问题'];
    const indices = sections.map(section => prompt.indexOf('## **' + section + '**'));
    assert.ok(indices.every((index, n) => index >= 0 && (n === 0 || index > indices[n - 1])));
    assert.match(prompt, /动物有效不等于人体有效/);
    assert.match(prompt, /不要求普通 AI Trending 日榜/);
    assert.doesNotMatch(prompt, /预测概率.*XX%|## \*\*📎 今日可引用要点/);
});

test('daily media repair uses only the matching cited source and never repeats images in FAQ', () => {
    const input = '## **🔥 今日焦点 TOP 1**\n\n### 1. 研究\n\n[研究报道](https://example.org/a)发现机制线索。\n\n## **❓ 相关问题**\n\n### 能否应用？\n\n[研究报道](https://example.org/a)仅是早期研究。';
    const candidates = [
        { title: '研究来源', url: 'https://example.org/a', mediaUrl: 'https://example.org/a.jpg' },
        { title: '其他来源', url: 'https://example.org/b', mediaUrl: 'https://example.org/b.jpg' },
    ];
    const output = restoreBioDailySourceMedia(input, candidates);
    assert.equal((output.match(/!\[/g) || []).length, 1);
    assert.match(output, /a\.jpg/);
    assert.doesNotMatch(output, /b\.jpg/);
    assert.doesNotMatch(output.slice(output.indexOf('## **❓')), /!\[/);
    assert.equal(restoreBioDailySourceMedia(output, candidates), output);
});

test('ordinary longevity daily excludes crop-only applications without excluding biomedical methods', () => {
    assert.equal(isBioDailyPaperCandidate({ title: 'Potato leaf disease CNN', text: 'Neural network disease classification on PlantVillage farms.' }), false);
    assert.equal(isBioDailyPaperCandidate({ title: 'Single-cell trajectory inference', text: 'Neural network on single-cell benchmarks.' }), true);
    assert.equal(isBioDailyPaperCandidate({ title: 'Plant-derived drug discovery', text: 'Machine learning for human Alzheimer drug discovery.' }), true);
});

test('same source is not repeated across news columns, while sourced FAQ stays', () => {
    const input = '## **🔥 今日焦点 TOP 2**\n\n### 1. 甲\n[甲](https://example.org/a)\n\n### 2. 乙\n[乙](https://example.org/b)\n\n## **⚡ 产品与功能更新**\n\n### 重复甲\n[甲](https://example.org/a?utm_source=test)\n\n## **❓ 相关问题**\n\n### 甲能否应用？\n[甲](https://example.org/a)仍需核查。';
    const output = deduplicateBioDailyNews(input);
    assert.doesNotMatch(output, /产品与功能更新|重复甲/);
    assert.match(output, /甲能否应用/);
    assert.match(output, /TOP 2/);
    assert.equal(deduplicateBioDailyNews(output), output);
});

test('duplicate TOP sources are removed and remaining ranks/count stay truthful', () => {
    const output = deduplicateBioDailyNews('## **🔥 今日焦点 TOP 2**\n\n### 1. 甲\n[甲](https://example.org/a)\n\n### 2. 又甲\n[甲](https://example.org/a)');
    assert.match(output, /TOP 1/);
    assert.doesNotMatch(output, /### 2\./);
});

test('every source link in a merged story participates in cross-column deduplication', () => {
    const input='## **🔥 今日焦点 TOP 1**\n\n### 1. 研究和代码\n[论文](https://example.org/paper)与[仓库](https://github.com/example/brain)对应同一事件。\n\n## **⌘ 开源 TOP 项目**\n\n### 重复代码\n[仓库](https://github.com/example/brain?utm_source=test)又介绍一遍。\n\n### 独立项目\n[其他仓库](https://github.com/example/other)功能。';
    const output=deduplicateBioDailyNews(input);
    assert.doesNotMatch(output,/重复代码|又介绍一遍/);
    assert.match(output,/研究和代码/);
    assert.match(output,/独立项目/);
    assert.match(output,/https:\/\/github.com\/example\/brain/);
    assert.match(output,/https:\/\/example.org\/paper/);
    assert.equal(deduplicateBioDailyNews(output),output);
});

test('TOP reading removes explicit cross-reference placeholders and repairs duplicate numbering', () => {
    const input = '## **🔥 今日焦点 TOP 10**\n\n### 1. 甲\n[甲](https://example.org/a)有新结果。\n\n### 2. 项目预留\n*见下方开源 TOP 项目*\n\n### 2. 乙\n[乙](https://example.org/b)尚未临床验证。\n\n### 3. 已报道\n（已在TOP 1详述，此处不重复。）\n\n## **⌘ 开源 TOP 项目**\n\n### 项目\n[仓库](https://github.com/example/project)可试用。';
    const output = deduplicateBioDailyNews(input);
    assert.match(output, /TOP 2/);
    assert.doesNotMatch(output, /见下方|此处不重复|项目预留/);
    assert.match(output, /### 2\. 乙/);
    assert.match(output, /尚未临床验证/);
    assert.match(output, /github.com\/example\/project/);
    assert.equal(deduplicateBioDailyNews(output), output);
});

test('daily FAQ does not expand secondary news into legal or regulatory advice', () => {
    const input = '## **🔥 今日焦点 TOP 1**\n\n### 1. 保存服务\n[报道](https://example.org/service)无疗效证据。\n\n## **❓ 相关问题**\n\n### 有何监管差异？\n依据第361条及BLA法规解释。';
    const output = deduplicateBioDailyNews(input);
    assert.doesNotMatch(output, /相关问题|BLA/);
    assert.match(output, /无疗效证据/);
});

test('scheduled failures identify only the offending item and source reason', () => {
    const first = '## **🔥 今日焦点 TOP 2**\n### 1. 正常\n[报道](https://example.org/study)\n### 2. 标题\n';
    const inputs = ['Url: https://example.org/study'];
    for (const [suffix, reason] of [
        ['未附链接。', 'missing_source'],
        ['![配图](https://example.org/study)', 'missing_source'],
        ['[原文](https://example.org/private?param=hidden)', 'unknown_source'],
        ['[报道](https://example.org/study)及[其他](https://example.org/elsewhere)', 'unknown_source'],
    ]) {
        assert.throws(() => assertBioDailyBodySources(first + suffix, inputs), error => {
            assert.deepEqual(error.dailySourceDiagnostics, { item: 2, reason });
            assert.ok(error.message.endsWith('(item 2, ' + reason + ')'));
            assert.doesNotMatch(error.message, /http|hidden|标题|配图/);
            return true;
        });
    }
});

test('post-deduplication ranks replace bold internal ranks without changing title numbers or links', () => {
    const input = '## **🔥 今日焦点 TOP 3**\n### 1. **1. 标题**\n[甲](https://example.org/a)\n### 2. **2. 重复**\n[甲](https://example.org/a)\n### 3. **9. 3.5 个单位**\n[乙](https://example.org/b)\n';
    const expected = '## **🔥 今日焦点 TOP 2**\n### 1. **标题**\n[甲](https://example.org/a)\n### 2. **3.5 个单位**\n[乙](https://example.org/b)\n';
    assert.equal(deduplicateBioDailyNews(input), expected);
    assert.equal(deduplicateBioDailyNews(expected), expected);
    const year = '## **🔥 今日焦点 TOP 1**\n### 1. **2026. 年度简报**\n[甲](https://example.org/a)';
    assert.equal(deduplicateBioDailyNews(year), year);
});
