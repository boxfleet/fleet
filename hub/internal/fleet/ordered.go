package fleet

import "container/list"

type entry[V any] struct {
	key   string
	value V
}

// ordered is a map that iterates from the oldest entry to the newest.
type ordered[V any] struct {
	elements map[string]*list.Element
	order    *list.List
}

func newOrdered[V any]() *ordered[V] {
	return &ordered[V]{elements: map[string]*list.Element{}, order: list.New()}
}

func (o *ordered[V]) len() int { return len(o.elements) }

func (o *ordered[V]) get(key string) (V, bool) {
	element, ok := o.elements[key]
	if !ok {
		var none V
		return none, false
	}
	return element.Value.(entry[V]).value, true
}

func (o *ordered[V]) set(key string, value V) {
	if element, ok := o.elements[key]; ok {
		element.Value = entry[V]{key, value}
		return
	}
	o.elements[key] = o.order.PushBack(entry[V]{key, value})
}

func (o *ordered[V]) delete(key string) {
	if element, ok := o.elements[key]; ok {
		o.order.Remove(element)
		delete(o.elements, key)
	}
}

// renew moves the entry to the end, so that trim drops the entry that is quiet for longest.
func (o *ordered[V]) renew(key string, value V, limit int) {
	o.delete(key)
	o.set(key, value)
	o.trim(limit)
}

// trim drops the oldest entries, because an agent chooses how many hosts and records it makes.
func (o *ordered[V]) trim(limit int) (dropped []string) {
	for o.len() > limit {
		key := o.order.Front().Value.(entry[V]).key
		o.delete(key)
		dropped = append(dropped, key)
	}
	return dropped
}

func (o *ordered[V]) all(yield func(string, V) bool) {
	for element := o.order.Front(); element != nil; {
		next := element.Next()
		current := element.Value.(entry[V])
		if !yield(current.key, current.value) {
			return
		}
		element = next
	}
}

type set = ordered[struct{}]

func (o *ordered[V]) keys() []string {
	keys := make([]string, 0, o.len())
	for key := range o.all {
		keys = append(keys, key)
	}
	return keys
}

func (o *ordered[V]) values() []V {
	values := make([]V, 0, o.len())
	for _, value := range o.all {
		values = append(values, value)
	}
	return values
}

// pick returns the entries that still exist among the given keys.
func (o *ordered[V]) pick(keys *set) []V {
	values := []V{}
	for key := range keys.all {
		if value, ok := o.get(key); ok {
			values = append(values, value)
		}
	}
	return values
}
