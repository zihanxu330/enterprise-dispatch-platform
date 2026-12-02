// 模型只提取备注里的技能标签，不负责选人。
const { extractModelTags } = require('./note_model');

module.exports = { extractModelTags };
