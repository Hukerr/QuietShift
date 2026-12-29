from expense_tracker.models import format_cents

LABEL = '分类小计'
TINT = '#26678b'


def summary(items):
    spent = {}
    for item in items:
        spent[item.category] = spent.get(item.category, 0) + item.amount_cents
    biggest = sorted(spent, key=spent.get, reverse=True)[:3]
    return '     /     '.join(f'{cat}   ¥ {format_cents(spent[cat])}' for cat in biggest) or '还没有分类数据'
