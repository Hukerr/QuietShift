from expense_tracker.models import format_cents

LABEL = '单笔分析'
TINT = '#97502b'


def summary(items):
    if not items:
        return '还没有支出'
    peak = max(items, key=lambda item: item.amount_cents)
    mean = (sum(item.amount_cents for item in items) + len(items)//2)//len(items)
    return f'单笔最高   ¥ {format_cents(peak.amount_cents)}    ·    {peak.category}       /       均值   ¥ {format_cents(mean)}'
