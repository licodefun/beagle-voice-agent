import unittest
from grounding import stack_intent, stack_reply
from grounding import contextual_system, own_documents, OWNER_ID

class OwnDocumentsTests(unittest.TestCase):
    GPU59 = 'Gg89Kii1TiAE4556yjADp2QSkxo4WjSGz6vetUNdzzRs'
    STRANGER = '00000000000000000000000000000000000000000000'

    def test_list_is_read_fresh(self):
        self.assertIn('dual-4090-rpc-pool-plan-2026-12-03.md', own_documents())

    def test_team_context_lists_pool_plan(self):
        # 2026-12-05 01:43 PST: the text agent told gpu-59 no such paper
        # exists when he asked for the dual-4090 pool plan.
        self.assertIn('dual-4090-rpc-pool-plan-2026-12-03.md', contextual_system(self.GPU59))

    def test_owner_context_lists_documents(self):
        self.assertIn('dual-4090-rpc-pool-plan-2026-12-03.md', contextual_system(OWNER_ID))

    def test_user_context_hides_documents(self):
        # General users get public info only — Noor's internal docs stay internal.
        self.assertNotIn('dual-4090-rpc-pool-plan-2026-12-03.md', contextual_system(self.STRANGER))

class StackIntentTests(unittest.TestCase):
    def test_wei_call_questions_hit(self):
        # Verbatim from live call 4B927E01 (2026-11-16), where the LLM
        # answered both with evasions ('no update notice', 'no updates').
        self.assertTrue(stack_intent('你现在模型换成功了吗'))
        self.assertTrue(stack_intent('你最近更新了什么'))

    def test_english_variants_hit(self):
        self.assertTrue(stack_intent('did you switch the model successfully?'))
        self.assertTrue(stack_intent('are you running on the 4090 now'))
        self.assertTrue(stack_intent('what did you update'))

    def test_unrelated_questions_miss(self):
        self.assertFalse(stack_intent('你好'))
        self.assertFalse(stack_intent('Can you speak French?'))
        self.assertFalse(stack_intent('what is a language model'))
        self.assertFalse(stack_intent('你最近怎么样'))

    def test_wei_second_call_questions_hit(self):
        # Verbatim from live call C0D74C79 (2026-11-16), where both
        # questions went to the LLM and got vague non-answers.
        self.assertTrue(stack_intent('现在这个速度快快你用的是什么模型'))
        self.assertTrue(stack_intent('所以还是CPU的并不是用的4090的模型'))
        self.assertTrue(stack_intent('what model are you using now'))

    def test_statements_and_pronunciation_miss(self):
        # Comparing models, or teaching the 4090 pronunciation, is not
        # asking which stack serves the call.
        self.assertFalse(stack_intent('对你应该读4090不是4090'))
        self.assertFalse(stack_intent('那这个比你本地的模型要强很多'))

    def test_reply_language_follows_caller(self):
        self.assertIn('4090', stack_reply('你现在模型换成功了吗'))
        self.assertIn('换成功了', stack_reply('你现在模型换成功了吗'))
        self.assertIn('4090', stack_reply('did the switch work'))

if __name__ == '__main__':
    unittest.main()

from grounding import group_intent, group_reply
from beagle_faq import beagle_topic

class GroupIntentTests(unittest.TestCase):
    def test_helen_verbatim_questions_hit(self):
        # Verbatim from Helen (helenwu-avon), 2026-12-05 00:00 PST: both
        # got the scope-redirect brush-off 4 times because beagle_topic
        # had no English 'group'/'create'/'cost' keywords.
        self.assertTrue(group_intent('I have only one group for now.  Any other costs once we start the group'))
        self.assertTrue(group_intent('Can you create a group, Houyuan…'))
        self.assertTrue(beagle_topic('I have only one group for now.  Any other costs once we start the group'))
        self.assertTrue(beagle_topic('Can you create a group, Houyuan…'))

    def test_group_reply_answers_both_questions(self):
        r = group_reply('Can you create a group, Houyuan…')
        self.assertIn('groups.beagles.eth', r)
        self.assertIn('create', r)
        self.assertIn('$1', r)
        self.assertIn("can't create", r)

    def test_unrelated_questions_miss(self):
        self.assertFalse(group_intent('Can you speak French?'))
        self.assertFalse(group_intent('what is a language model'))
        self.assertFalse(group_intent('你好'))
